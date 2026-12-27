import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { mkdir, readFile, readdir, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

export type DeveloperTaskEvent = {
  type: 'developer_event';
  taskId: string;
  sequence: number;
  timestamp: string;
  eventType: string;
  [key: string]: unknown;
};

type StoredTask = {
  taskId: string;
  sessionId: string;
  workspaceId?: string;
  conversationId?: string;
  messageId?: string;
  userId?: number;
  startedAt: string;
  status: 'running' | 'completed' | 'failed' | 'cancelled' | 'interrupted';
  nextSequence: number;
  events: DeveloperTaskEvent[];
};

const MAX_EVENTS_PER_TASK = 2000;
const MAX_STORED_TASKS = 2000;
const MAX_EVENTS_PER_PAGE = 300;

@Injectable()
export class DeveloperTaskHistoryService {
  private readonly directory = resolve(process.env.UGRONITH_TASK_HISTORY_DIR?.trim() || join(process.cwd(), '.ugronith', 'developer-tasks'));
  private readonly tasks = new Map<string, StoredTask>();
  private readonly writes = new Map<string, Promise<void>>();

  async begin(taskId: string, sessionId: string, workspaceId?: string, context: { conversationId?: string; messageId?: string; userId?: number } = {}) {
    const existing = this.tasks.get(taskId) ?? await this.load(taskId);
    if (existing) {
      if (!this.owns(existing, sessionId, workspaceId, context.userId)) throw new NotFoundException('This Developer task belongs to another session.');
      throw new ConflictException('This Developer task has already started.');
    }
    const task: StoredTask = {
      taskId, sessionId, workspaceId,
      conversationId: context.conversationId,
      messageId: context.messageId,
      userId: context.userId,
      startedAt: new Date().toISOString(),
      status: 'running', nextSequence: 1, events: [],
    };
    await this.persist(task);
    this.tasks.set(taskId, task);
    await this.pruneOldTasks();
    return task;
  }

  async record(taskId: string, eventType: string, values: Record<string, unknown> = {}, publish?: (event: DeveloperTaskEvent) => void) {
    const task = this.tasks.get(taskId);
    if (!task) throw new NotFoundException('Developer task history is not available.');
    const event: DeveloperTaskEvent = {
      type: 'developer_event',
      taskId,
      sequence: task.nextSequence++,
      timestamp: new Date().toISOString(),
      eventType,
      ...values,
    };
    task.events.push(event);
    if (task.events.length > MAX_EVENTS_PER_TASK) task.events.splice(0, task.events.length - MAX_EVENTS_PER_TASK);
    if (eventType === 'task.completed') task.status = 'completed';
    if (eventType === 'task.failed') task.status = 'failed';
    if (eventType === 'task.cancelled') task.status = 'cancelled';
    if (eventType === 'task.interrupted') task.status = 'interrupted';
    await this.persist(task);
    publish?.(event);
    return event;
  }

  async getEvents(taskId: string, sessionId: string, workspaceId: string | undefined, afterSequence = 0, userId?: number, limit = MAX_EVENTS_PER_PAGE) {
    let task = this.tasks.get(taskId);
    const recoveredAfterRestart = !task;
    if (!task) {
      task = await this.load(taskId);
    }
    if (!task || !this.owns(task, sessionId, workspaceId, userId)) throw new NotFoundException('Developer task history is not available for this session.');
    if (recoveredAfterRestart && task.status === 'running') {
      this.tasks.set(taskId, task);
      await this.record(taskId, 'task.interrupted', { reason: 'Backend restarted before this task finished.' });
    }
    const available = task.events.filter((event) => event.sequence > afterSequence);
    const events = available.slice(0, Math.min(MAX_EVENTS_PER_PAGE, Math.max(1, limit)));
    return { taskId, status: task.status, events, hasMore: available.length > events.length };
  }

  async listConversationTasks(conversationId: string, userId: number) {
    let names: string[];
    try { names = (await readdir(this.directory)).filter((name) => /^[0-9a-f-]{36}\.json$/i.test(name)); }
    catch { return { tasks: [] }; }
    const tasks = await Promise.all(names.map((name) => this.load(name.slice(0, -5))));
    return { tasks: tasks.filter((task): task is StoredTask => Boolean(task && task.userId === userId && task.conversationId === conversationId))
      .sort((a, b) => a.startedAt.localeCompare(b.startedAt))
      .map(({ taskId, sessionId, workspaceId, messageId, status, startedAt }) => ({ taskId, sessionId, workspaceId, messageId, status, startedAt })) };
  }

  async assertAccess(taskId: string, sessionId: string, workspaceId: string | undefined, userId?: number) {
    const task = this.tasks.get(taskId) ?? await this.load(taskId);
    if (!task || !this.owns(task, sessionId, workspaceId, userId)) throw new NotFoundException('Developer task history is not available for this session.');
  }

  private owns(task: StoredTask, sessionId: string, workspaceId: string | undefined, userId?: number) {
    return task.sessionId === sessionId && task.workspaceId === workspaceId && task.userId === userId;
  }

  private async load(taskId: string) {
    if (!/^[0-9a-f-]{36}$/i.test(taskId)) return undefined;
    try {
      const raw = await readFile(this.filePath(taskId), 'utf8');
      const task = JSON.parse(raw) as StoredTask;
      if (task.taskId !== taskId || !Array.isArray(task.events) || !Number.isInteger(task.nextSequence)) return undefined;
      task.startedAt ??= task.events[0]?.timestamp ?? new Date(0).toISOString();
      return task;
    } catch { return undefined; }
  }

  private async persist(task: StoredTask) {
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

  private async pruneOldTasks() {
    let names: string[];
    try { names = (await readdir(this.directory)).filter((name) => /^[0-9a-f-]{36}\.json$/i.test(name)); }
    catch { return; }
    if (names.length <= MAX_STORED_TASKS) return;
    const entries = await Promise.all(names.map(async (name) => {
      const path = join(this.directory, name);
      try { return { path, modified: (await stat(path)).mtimeMs, task: await this.load(name.slice(0, -5)) }; }
      catch { return { path, modified: 0, task: undefined }; }
    }));
    entries.sort((a, b) => a.modified - b.modified);
    const removable = entries.filter(({ task }) => task?.status !== 'running');
    await Promise.all(removable.slice(0, Math.max(0, entries.length - MAX_STORED_TASKS)).map(({ path }) => unlink(path).catch(() => undefined)));
  }
}
