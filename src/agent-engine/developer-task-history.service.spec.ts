import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { DeveloperTaskHistoryService } from './developer-task-history.service.js';

let directory = '';
describe('DeveloperTaskHistoryService', () => {
  afterEach(async () => {
    vi.unstubAllEnvs();
    if (directory) await rm(directory, { recursive: true, force: true });
    directory = '';
  });

  it('persists ordered events and returns only events after the reconnect cursor', async () => {
    directory = await mkdtemp(join(tmpdir(), 'Ugronith-task-history-'));
    vi.stubEnv('UGRONITH_TASK_HISTORY_DIR', directory);
    const taskId = randomUUID();
    const history = new DeveloperTaskHistoryService();
    await history.begin(taskId, taskId);
    await history.record(taskId, 'task.started');
    await history.record(taskId, 'activity.started', { activityId: 'activity-a' });
    await history.record(taskId, 'task.completed');

    const restarted = new DeveloperTaskHistoryService();
    const result = await restarted.getEvents(taskId, taskId, undefined, 1);
    expect(result.status).toBe('completed');
    expect(result.events.map((event) => event.sequence)).toEqual([2, 3]);
  });

  it('marks interrupted running tasks cancelled after a backend restart and enforces task ownership', async () => {
    directory = await mkdtemp(join(tmpdir(), 'Ugronith-task-history-'));
    vi.stubEnv('UGRONITH_TASK_HISTORY_DIR', directory);
    const taskId = randomUUID();
    const history = new DeveloperTaskHistoryService();
    await history.begin(taskId, taskId);
    await history.record(taskId, 'task.started');

    const restarted = new DeveloperTaskHistoryService();
    const recovered = await restarted.getEvents(taskId, taskId, undefined);
    expect(recovered.status).toBe('cancelled');
    expect(recovered.events.at(-1)?.eventType).toBe('task.cancelled');
    await expect(restarted.getEvents(taskId, randomUUID(), undefined)).rejects.toThrow();
  });
});
