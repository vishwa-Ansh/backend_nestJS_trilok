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

  it('marks interrupted running tasks distinctly after a backend restart and enforces task ownership', async () => {
    directory = await mkdtemp(join(tmpdir(), 'Ugronith-task-history-'));
    vi.stubEnv('UGRONITH_TASK_HISTORY_DIR', directory);
    const taskId = randomUUID();
    const history = new DeveloperTaskHistoryService();
    await history.begin(taskId, taskId);
    await history.record(taskId, 'task.started');

    const restarted = new DeveloperTaskHistoryService();
    const recovered = await restarted.getEvents(taskId, taskId, undefined);
    expect(recovered.status).toBe('interrupted');
    expect(recovered.events.at(-1)?.eventType).toBe('task.interrupted');
    await expect(restarted.getEvents(taskId, randomUUID(), undefined)).rejects.toThrow();
  });

  it('restores task links by saved conversation and user message after a service restart', async () => {
    directory = await mkdtemp(join(tmpdir(), 'Ugronith-task-history-'));
    vi.stubEnv('UGRONITH_TASK_HISTORY_DIR', directory);
    const taskId = randomUUID();
    const history = new DeveloperTaskHistoryService();
    await history.begin(taskId, taskId, undefined, { conversationId: '42', messageId: '91', userId: 7 });
    await history.record(taskId, 'task.started');

    const restarted = new DeveloperTaskHistoryService();
    await expect(restarted.listConversationTasks('42', 8)).resolves.toEqual({ tasks: [] });
    await expect(restarted.listConversationTasks('42', 7)).resolves.toMatchObject({ tasks: [{ taskId, sessionId: taskId, messageId: '91', status: 'running' }] });
    await expect(restarted.getEvents(taskId, taskId, undefined, 0, 8)).rejects.toThrow();
    await expect(restarted.getEvents(taskId, taskId, undefined, 0, 7)).resolves.toMatchObject({ status: 'interrupted' });
  });

  it('rejects a repeated task id instead of resetting its event sequence', async () => {
    directory = await mkdtemp(join(tmpdir(), 'Ugronith-task-history-'));
    vi.stubEnv('UGRONITH_TASK_HISTORY_DIR', directory);
    const taskId = randomUUID();
    const history = new DeveloperTaskHistoryService();
    await history.begin(taskId, taskId);
    await history.record(taskId, 'task.started');

    await expect(history.begin(taskId, taskId)).rejects.toThrow('already started');
    await expect(history.getEvents(taskId, taskId, undefined)).resolves.toMatchObject({ events: [{ sequence: 1, eventType: 'task.started' }] });
  });

  it('returns large histories in stable sequence pages', async () => {
    directory = await mkdtemp(join(tmpdir(), 'Ugronith-task-history-'));
    vi.stubEnv('UGRONITH_TASK_HISTORY_DIR', directory);
    const taskId = randomUUID();
    const history = new DeveloperTaskHistoryService();
    await history.begin(taskId, taskId);
    for (let index = 0; index < 305; index += 1) await history.record(taskId, 'activity.completed', { activityId: `activity-${index}` });

    const firstPage = await history.getEvents(taskId, taskId, undefined, 0, undefined, 300);
    const secondPage = await history.getEvents(taskId, taskId, undefined, 300, undefined, 300);
    expect(firstPage.events.map((event) => event.sequence)).toHaveLength(300);
    expect(firstPage.hasMore).toBe(true);
    expect(secondPage.events.map((event) => event.sequence)).toEqual([301, 302, 303, 304, 305]);
    expect(secondPage.hasMore).toBe(false);
  });
});
