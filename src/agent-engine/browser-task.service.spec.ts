import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BrowserTaskService } from './browser-task.service.js';

let directory = '';
const service = async () => {
  directory = await mkdtemp(join(tmpdir(), 'ugronith-browser-task-'));
  vi.stubEnv('UGRONITH_BROWSER_TASK_DIR', directory);
  return new BrowserTaskService();
};

describe('BrowserTaskService', () => {
  afterEach(async () => { vi.unstubAllEnvs(); if (directory) await rm(directory, { recursive: true, force: true }); directory = ''; });

  it('validates action types, step count, and safe navigation URLs', async () => {
    const tasks = await service();
    await expect(tasks.create(7, 'Open docs', [{ type: 'navigate', url: 'javascript:alert(1)' }])).rejects.toThrow('credential-free HTTP(S)');
    await expect(tasks.create(7, 'Do too much', Array.from({ length: 13 }, () => ({ type: 'reload' })))).rejects.toThrow('1 to 12 actions');
    await expect(tasks.create(7, 'Unknown action', [{ type: 'execute_js', code: 'alert(1)' }])).rejects.toThrow('not supported');
  });

  it('creates durable owned tasks and executes actions in sequence', async () => {
    const tasks = await service();
    const created = await tasks.create(7, 'Open and read a page', [{ type: 'navigate', url: 'https://example.com' }, { type: 'read', selector: 'main' }]);
    const first = await tasks.claimNext(7, 'session-a');
    expect(first).toMatchObject({ taskId: created.taskId, step: { index: 0, action: { type: 'navigate' } } });
    await expect(tasks.claimNext(7, 'session-a')).resolves.toEqual({ task: null });
    await tasks.report(7, 'session-a', created.taskId, 0, { title: 'Example' });
    const second = await tasks.claimNext(7, 'session-a');
    expect(second).toMatchObject({ step: { index: 1, action: { type: 'read', selector: 'main' } } });
    await tasks.report(7, 'session-a', created.taskId, 1, { text: 'Page content' });
    const restored = new BrowserTaskService();
    await expect(restored.get(created.taskId, 7)).resolves.toMatchObject({ status: 'completed', steps: [{ result: { title: 'Example' } }, { result: { text: 'Page content' } }] });
    await expect(restored.get(created.taskId, 8)).rejects.toThrow('not available for this user');
  });

  it('binds each task to one extension session and requires approval for clicks', async () => {
    const tasks = await service();
    const created = await tasks.create(11, 'Open a result', [{ type: 'click', selector: 'a.result' }]);
    await expect(tasks.claimNext(11, 'session-a')).resolves.toMatchObject({ taskId: created.taskId, status: 'waiting_approval', stepIndex: 0 });
    await expect(tasks.approve(11, created.taskId, 0, true)).resolves.toMatchObject({ steps: [{ approved: true, status: 'queued' }] });
    await expect(tasks.claimNext(11, 'session-a')).resolves.toMatchObject({ browserSessionId: 'session-a', step: { index: 0 } });
    await expect(tasks.claimNext(11, 'session-b')).resolves.toEqual({ task: null });
    await expect(tasks.report(11, 'session-b', created.taskId, 0, { status: 'clicked' })).rejects.toThrow();
    for (const [userId, action] of [[12, { type: 'fill', selector: '#name', value: 'A' }], [13, { type: 'select', selector: '#country', value: 'IN' }]] as const) {
      const formTask = await tasks.create(userId, 'Update a field', [action]);
      await expect(tasks.claimNext(userId, 'session-form')).resolves.toMatchObject({ status: 'waiting_approval', stepIndex: 0 });
      await tasks.approve(userId, formTask.taskId, 0, false);
      await expect(tasks.get(formTask.taskId, userId)).resolves.toMatchObject({ status: 'cancelled' });
    }
  });

  it('records failures and supports cancellation of waiting work', async () => {
    const tasks = await service();
    const failed = await tasks.create(13, 'Reload', [{ type: 'reload' }]);
    await tasks.claimNext(13, 'session-c');
    await tasks.report(13, 'session-c', failed.taskId, 0, undefined, 'Permission denied');
    await expect(tasks.get(failed.taskId, 13)).resolves.toMatchObject({ status: 'failed', steps: [{ status: 'failed', error: 'Permission denied' }] });
    const cancelled = await tasks.create(13, 'Open docs', [{ type: 'navigate', url: 'https://example.com' }]);
    await expect(tasks.cancel(cancelled.taskId, 13)).resolves.toMatchObject({ status: 'cancelled' });
  });

  it('retries a safe read once and does not retry a click', async () => {
    const tasks = await service();
    const read = await tasks.create(15, 'Read docs', [{ type: 'read', selector: 'main' }]);
    await tasks.claimNext(15, 'session-e');
    await tasks.report(15, 'session-e', read.taskId, 0, undefined, 'Page is still loading');
    await expect(tasks.claimNext(15, 'session-e')).resolves.toMatchObject({ step: { index: 0, action: { type: 'read' } } });
    await tasks.report(15, 'session-e', read.taskId, 0, undefined, 'Page access denied');
    await expect(tasks.get(read.taskId, 15)).resolves.toMatchObject({ status: 'failed' });
    const click = await tasks.create(15, 'Click the menu', [{ type: 'click', selector: 'button.menu' }]);
    await tasks.claimNext(15, 'session-e'); await tasks.approve(15, click.taskId, 0, true); await tasks.claimNext(15, 'session-e');
    await tasks.report(15, 'session-e', click.taskId, 0, undefined, 'No such element');
    await expect(tasks.get(click.taskId, 15)).resolves.toMatchObject({ status: 'failed' });
  });

  it('continues long page reads in bounded sequential chunks', async () => {
    const tasks = await service();
    const created = await tasks.create(14, 'Read all of this long page', [{ type: 'read', selector: 'main' }]);
    await tasks.claimNext(14, 'session-d');
    await tasks.report(14, 'session-d', created.taskId, 0, { text: 'first page chunk', offset: 0, nextOffset: 12_000, totalTextLength: 20_000, hasMore: true });
    const next = await tasks.claimNext(14, 'session-d');
    expect(next).toMatchObject({ step: { index: 1, action: { type: 'read', selector: 'main', offset: 12_000, length: 12_000 } } });
    await tasks.report(14, 'session-d', created.taskId, 1, { text: 'remaining page text', offset: 12_000, nextOffset: 20_000, totalTextLength: 20_000, hasMore: false });
    await expect(tasks.get(created.taskId, 14)).resolves.toMatchObject({ status: 'completed', steps: [{ status: 'complete' }, { status: 'complete' }] });
  });

  it('keeps screenshot payload private while exposing capture status to the UI', async () => {
    const tasks = await service();
    const created = await tasks.create(16, 'Capture the visible page', [{ type: 'screenshot' }]);
    await tasks.claimNext(16, 'session-f');
    await tasks.report(16, 'session-f', created.taskId, 0, { status: 'captured', dataUrl: 'data:image/jpeg;base64,dGVzdA==' });
    await expect(tasks.get(created.taskId, 16)).resolves.toMatchObject({ steps: [{ result: { status: 'captured', screenshotAvailable: true } }] });
    await expect(tasks.getForExecution(created.taskId, 16)).resolves.toMatchObject({ steps: [{ result: { dataUrl: 'data:image/jpeg;base64,dGVzdA==' } }] });
  });
});
