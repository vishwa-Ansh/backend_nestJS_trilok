import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

export type BrowserAction =
  | { type: 'navigate' | 'open_link' | 'create_tab'; url: string }
  | { type: 'search'; query: string }
  | { type: 'click' | 'extract_results'; selector: string }
  | { type: 'read'; selector: string; offset?: number; length?: number }
  | { type: 'scroll'; direction: 'up' | 'down'; distance: number }
  | { type: 'fill'; selector: string; value: string }
  | { type: 'select'; selector: string; value: string }
  | { type: 'switch_tab'; tabId: string }
  | { type: 'reload' | 'screenshot' };

export type BrowserTaskStep = {
  index: number;
  action: BrowserAction;
  status: 'queued' | 'waiting_approval' | 'running' | 'complete' | 'failed';
  requiresApproval?: boolean;
  approved?: boolean;
  attempts?: number;
  startedAt?: string;
  completedAt?: string;
  result?: unknown;
  error?: string;
};

export type BrowserTask = {
  taskId: string;
  userId: number;
  browserSessionId?: string;
  objective: string;
  status: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';
  createdAt: string;
  updatedAt: string;
  currentStep: number;
  steps: BrowserTaskStep[];
};

const MAX_STEPS = 12;
const MAX_RESULT_CHARACTERS = 30_000;

@Injectable()
export class BrowserTaskService {
  private readonly directory = resolve(process.env.UGRONITH_BROWSER_TASK_DIR?.trim() || join(process.cwd(), '.ugronith', 'browser-tasks'));
  private readonly tasks = new Map<string, BrowserTask>();
  private readonly writes = new Map<string, Promise<void>>();

  async create(userId: number, objective: string, actions: unknown[]) {
    if (!Number.isSafeInteger(userId) || userId < 1) throw new BadRequestException('A signed-in user is required for browser tasks.');
    if (!objective.trim() || objective.length > 1000) throw new BadRequestException('Browser task objective must be 1 to 1000 characters.');
    if (!Array.isArray(actions) || actions.length < 1 || actions.length > MAX_STEPS) throw new BadRequestException(`Browser tasks must contain 1 to ${MAX_STEPS} actions.`);
    const validated = actions.map((action) => this.validateAction(action));
    const now = new Date().toISOString();
    const task: BrowserTask = { taskId: randomUUID(), userId, objective: objective.trim(), status: 'queued', createdAt: now, updatedAt: now, currentStep: 0, steps: validated.map((action, index) => ({ index, action, status: 'queued' })) };
    task.steps.forEach((step) => { if (['click', 'fill', 'select'].includes(step.action.type)) step.requiresApproval = true; });
    await this.persist(task);
    this.tasks.set(task.taskId, task);
    return this.publicTask(task);
  }

  async claimNext(userId: number, browserSessionId: string) {
    const tasks = await this.listOwned(userId);
    const task = tasks.filter((item) => item.status === 'queued' || item.status === 'running').sort((a, b) => a.createdAt.localeCompare(b.createdAt)).find((item) => !item.browserSessionId || item.browserSessionId === browserSessionId);
    if (!task) return { task: null };
    task.browserSessionId ??= browserSessionId;
    task.status = 'running';
    const step = task.steps[task.currentStep];
    if (!step) { task.status = 'completed'; await this.persist(task); return { task: null }; }
    if (step.requiresApproval && !step.approved) {
      step.status = 'waiting_approval';
      task.updatedAt = new Date().toISOString();
      await this.persist(task);
      return { taskId: task.taskId, status: 'waiting_approval', stepIndex: step.index, action: step.action };
    }
    const startedAt = step.startedAt ? Date.parse(step.startedAt) : 0;
    if (step.status === 'running' && Date.now() - startedAt < 25_000) return { task: null };
    step.status = 'running';
    step.attempts = (step.attempts ?? 0) + 1;
    step.startedAt = new Date().toISOString();
    task.updatedAt = step.startedAt;
    await this.persist(task);
    return { taskId: task.taskId, objective: task.objective, browserSessionId, step: { index: step.index, action: step.action } };
  }

  async approve(userId: number, taskId: string, index: number, approved: boolean) {
    const task = await this.findOwned(taskId, userId);
    const step = task.steps[index];
    if (task.status !== 'running' || task.currentStep !== index || !step?.requiresApproval || step.status !== 'waiting_approval') throw new NotFoundException('This browser approval is no longer pending.');
    if (approved) { step.approved = true; step.status = 'queued'; }
    else { step.status = 'failed'; step.error = 'The user denied this browser action.'; step.completedAt = new Date().toISOString(); task.status = 'cancelled'; }
    task.updatedAt = new Date().toISOString();
    await this.persist(task);
    return this.publicTask(task);
  }

  async report(userId: number, browserSessionId: string, taskId: string, index: number, result?: unknown, error?: string) {
    const task = await this.findOwned(taskId, userId);
    if (task.status !== 'running' || task.browserSessionId !== browserSessionId || task.currentStep !== index) throw new NotFoundException('This browser task step is no longer active for this session.');
    const step = task.steps[index];
    if (!step || step.status !== 'running') throw new NotFoundException('This browser task step is no longer active.');
    step.completedAt = new Date().toISOString();
    if (error) {
      step.error = error.slice(0, 1000);
      const retryable = ['navigate', 'open_link', 'search', 'read', 'extract_results', 'switch_tab'].includes(step.action.type);
      if (retryable && (step.attempts ?? 1) < 2) step.status = 'queued';
      else { step.status = 'failed'; task.status = 'failed'; }
    }
    else {
      step.status = 'complete'; step.result = this.limitResult(result); task.currentStep += 1;
      if (step.action.type === 'read' && result && typeof result === 'object') {
        const observation = result as Record<string, unknown>;
        const nextOffset = observation.nextOffset;
        if (observation.hasMore === true && Number.isSafeInteger(nextOffset) && Number(nextOffset) > 0 && task.steps.length < MAX_STEPS) {
          task.steps.splice(task.currentStep, 0, { index: task.currentStep, action: { type: 'read', selector: step.action.selector, offset: Number(nextOffset), length: 12_000 }, status: 'queued' });
          task.steps.forEach((entry, entryIndex) => { entry.index = entryIndex; });
        }
      }
      if (task.currentStep >= task.steps.length) task.status = 'completed';
    }
    task.updatedAt = step.completedAt;
    await this.persist(task);
    return this.publicTask(task);
  }

  async get(taskId: string, userId: number) { return this.publicTask(await this.findOwned(taskId, userId)); }
  async getForExecution(taskId: string, userId: number) { return this.findOwned(taskId, userId); }

  async cancel(taskId: string, userId: number) {
    const task = await this.findOwned(taskId, userId);
    if (task.status === 'queued' || task.status === 'running') {
      task.status = 'cancelled';
      task.updatedAt = new Date().toISOString();
      await this.persist(task);
    }
    return this.publicTask(task);
  }

  private validateAction(value: unknown): BrowserAction {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new BadRequestException('Browser action must be an object.');
    const item = value as Record<string, unknown>;
    const text = (name: string, max: number) => {
      const result = item[name];
      if (typeof result !== 'string' || !result.trim() || result.length > max) throw new BadRequestException(`Browser action ${name} must be 1 to ${max} characters.`);
      return result.trim();
    };
    switch (item.type) {
      case 'navigate': case 'open_link': case 'create_tab': {
        const url = text('url', 2048);
        let parsed: URL;
        try { parsed = new URL(url); } catch { throw new BadRequestException('Browser navigation needs a valid URL.'); }
        if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) throw new BadRequestException('Browser actions can only open credential-free HTTP(S) URLs.');
        return { type: item.type, url: parsed.toString() };
      }
      case 'search': return { type: 'search', query: text('query', 500) };
      case 'click': case 'extract_results': return { type: item.type, selector: text('selector', 500) };
      case 'read': {
        const offset = typeof item.offset === 'number' ? Math.max(0, Math.min(120_000, Math.floor(item.offset))) : 0;
        const length = typeof item.length === 'number' ? Math.max(1_000, Math.min(12_000, Math.floor(item.length))) : 12_000;
        return { type: 'read', selector: typeof item.selector === 'string' && item.selector.trim() ? item.selector.trim().slice(0, 500) : 'body', offset, length };
      }
      case 'scroll': {
        if (item.direction !== 'up' && item.direction !== 'down') throw new BadRequestException('Scroll direction must be up or down.');
        const distance = typeof item.distance === 'number' ? Math.round(item.distance) : 600;
        return { type: 'scroll', direction: item.direction, distance: Math.max(100, Math.min(1200, distance)) };
      }
      case 'fill': return { type: 'fill', selector: text('selector', 500), value: text('value', 2000) };
      case 'select': return { type: 'select', selector: text('selector', 500), value: text('value', 500) };
      case 'switch_tab': return { type: 'switch_tab', tabId: text('tabId', 20) };
      case 'reload': return { type: 'reload' };
      case 'screenshot': return { type: 'screenshot' };
      default: throw new BadRequestException('Browser action type is not supported.');
    }
  }

  private async listOwned(userId: number) {
    let names: string[];
    try { names = (await readdir(this.directory)).filter((name) => /^[0-9a-f-]{36}\.json$/i.test(name)); }
    catch { return [...this.tasks.values()].filter((task) => task.userId === userId); }
    const tasks = await Promise.all(names.map((name) => this.load(name.slice(0, -5))));
    const owned = tasks.filter((task): task is BrowserTask => Boolean(task && task.userId === userId));
    for (const task of owned) this.tasks.set(task.taskId, task);
    return owned;
  }

  private async findOwned(taskId: string, userId: number) {
    const task = this.tasks.get(taskId) ?? await this.load(taskId);
    if (!task || task.userId !== userId) throw new NotFoundException('Browser task is not available for this user.');
    this.tasks.set(taskId, task);
    return task;
  }

  private async load(taskId: string) {
    if (!/^[0-9a-f-]{36}$/i.test(taskId)) return undefined;
    try {
      const task = JSON.parse(await readFile(this.filePath(taskId), 'utf8')) as BrowserTask;
      if (task.taskId !== taskId || !Number.isSafeInteger(task.userId) || !Array.isArray(task.steps) || task.steps.length > MAX_STEPS) return undefined;
      return task;
    } catch { return undefined; }
  }

  private async persist(task: BrowserTask) {
    const previous = this.writes.get(task.taskId) ?? Promise.resolve();
    const write = previous.catch(() => undefined).then(async () => {
      await mkdir(this.directory, { recursive: true });
      const path = this.filePath(task.taskId);
      const temporary = `${path}.${process.pid}.${Date.now()}.tmp`;
      await writeFile(temporary, JSON.stringify(task), { encoding: 'utf8', mode: 0o600 });
      await rename(temporary, path);
    });
    this.writes.set(task.taskId, write);
    await write;
  }

  private filePath(taskId: string) { return join(this.directory, `${taskId}.json`); }
  private limitResult(result: unknown) {
    if (result && typeof result === 'object' && typeof (result as Record<string, unknown>).dataUrl === 'string') {
      const screenshot = result as Record<string, unknown>;
      const dataUrl = screenshot.dataUrl as string;
      if (dataUrl.length > 1_500_000) return { status: 'screenshot too large', error: 'Screenshot exceeded the browser task limit.' };
      return { ...screenshot };
    }
    let serialized: string;
    try { serialized = JSON.stringify(result ?? null); } catch { return '[unserializable browser result]'; }
    if (serialized.length <= MAX_RESULT_CHARACTERS) return result;
    return serialized.slice(0, MAX_RESULT_CHARACTERS);
  }
  private publicTask(task: BrowserTask) {
    const { userId: _userId, browserSessionId: _browserSessionId, ...visible } = task;
    return { ...visible, steps: visible.steps.map((step) => {
      const result = step.result;
      if (result && typeof result === 'object' && typeof (result as Record<string, unknown>).dataUrl === 'string') return { ...step, result: { status: 'captured', screenshotAvailable: true } };
      return step;
    }) };
  }
}
