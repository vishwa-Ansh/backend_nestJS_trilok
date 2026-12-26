import { Injectable, NotFoundException } from '@nestjs/common';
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
  status: 'running' | 'completed' | 'failed' | 'cancelled';
  nextSequence: number;
  events: DeveloperTaskEvent[];
};

const MAX_EVENTS_PER_TASK = 300;
const MAX_STORED_TASKS = 60;

@Injectable()
export class DeveloperTaskHistoryService {
  private readonly directory = resolve(process.env.UGRONITH_TASK_HISTORY_DIR?.trim() || join(process.cwd(), '.ugronith', 'developer-tasks'));
  private readonly tasks = new Map<string, StoredTask>();
  private readonly writes = new Map<string, Promise<void>>();

  async begin(taskId: string, sessionId: string, workspaceId?: string) {
    let task = this.tasks.get(taskId);
    if (!task) {
      task = { taskId, sessionId, workspaceId, status: 'running', nextSequence: 1, events: [] };
      this.tasks.set(taskId, task);
      await this.persist(task);
      await this.pruneOldTasks();
    }
    if (task.sessionId !== sessionId || task.workspaceId !== workspaceId) throw new NotFoundException('This Developer task belongs to another session.');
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
    await this.persist(task);
    publish?.(event);
    return event;
  }

  async getEvents(taskId: string, sessionId: string, workspaceId: string | undefined, afterSequence = 0) {
    let task = this.tasks.get(taskId);
    if (!task) {
      task = await this.load(taskId);
      if (task?.status === 'running') {
        this.tasks.set(taskId, task);
        await this.record(taskId, 'task.cancelled', { reason: 'Backend restarted before this task finished.' });
      }
    }
    if (!task || task.sessionId !== sessionId || task.workspaceId !== workspaceId) throw new NotFoundException('Developer task history is not available for this session.');
    return { taskId, status: task.status, events: task.events.filter((event) => event.sequence > afterSequence) };
  }

  private async load(taskId: string) {
    try {
      const raw = await readFile(this.filePath(taskId), 'utf8');
      const task = JSON.parse(raw) as StoredTask;
      if (task.taskId !== taskId || !Array.isArray(task.events) || !Number.isInteger(task.nextSequence)) return undefined;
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
      try { return { path, modified: (await stat(path)).mtimeMs }; } catch { return { path, modified: 0 }; }
    }));
    entries.sort((a, b) => a.modified - b.modified);
    await Promise.all(entries.slice(0, entries.length - MAX_STORED_TASKS).map(({ path }) => unlink(path).catch(() => undefined)));
  }
}
