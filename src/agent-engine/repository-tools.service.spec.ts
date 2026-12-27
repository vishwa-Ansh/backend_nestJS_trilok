import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RepositoryToolsService } from './repository-tools.service.js';

let workspace = '';
let historyDirectory = '';
describe('RepositoryToolsService', () => {
  beforeEach(async () => {
    historyDirectory = await mkdtemp(join(tmpdir(), 'Ugronith-change-history-'));
    vi.stubEnv('UGRONITH_CHANGE_HISTORY_FILE', join(historyDirectory, 'changes.json'));
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    if (workspace) await rm(workspace, { recursive: true, force: true });
    if (historyDirectory) await rm(historyDirectory, { recursive: true, force: true });
    workspace = '';
    historyDirectory = '';
  });

  it('scopes reads and rejects traversal outside the configured workspace', async () => {
    workspace = await mkdtemp(join(tmpdir(), 'Ugronith-dev-tools-'));
    vi.stubEnv('DEVELOPER_WORKSPACE_ROOT', workspace);
    const service = new RepositoryToolsService();
    await expect(service.readFile({ path: '../outside.txt' })).rejects.toThrow(/permitted|escapes/i);
  });

  it('uses the workspace folder registered by the VS Code connector', async () => {
    workspace = await mkdtemp(join(tmpdir(), 'Ugronith-dev-tools-'));
    vi.stubEnv('DEVELOPER_WORKSPACE_ROOT', workspace);
    const selected = join(workspace, 'currently-open-project');
    await mkdir(selected);
    const service = new RepositoryToolsService();
    const context = await service.selectWorkspaceRoot(selected);
    expect(context.projectName).toBe('currently-open-project');
    expect((await service.context()).projectName).toBe('currently-open-project');
  });

  it('previews approved edits and can undo the latest tracked file change', async () => {
    workspace = await mkdtemp(join(tmpdir(), 'Ugronith-dev-tools-'));
    vi.stubEnv('DEVELOPER_WORKSPACE_ROOT', workspace);
    const service = new RepositoryToolsService();
    const events: Array<{ summary: string; diff?: string }> = [];
    const approveAndCapture = async (event: { summary: string; diff?: string }) => { events.push(event); return true; };
    await service.createFile({ path: 'src/example.ts', content: 'export const value = 1;\n' }, approveAndCapture);
    await service.editFile({ path: 'src/example.ts', oldText: 'value = 1', newText: 'value = 2' }, approveAndCapture);
    expect(events).toHaveLength(2);
    expect(events[1]?.diff).toContain('+export const value = 2;');
    await service.undoChange({}, approveAndCapture);
    expect(await readFile(join(workspace, 'src/example.ts'), 'utf8')).toBe('export const value = 1;\n');
  });

  it('does not create files when the operation is denied', async () => {
    workspace = await mkdtemp(join(tmpdir(), 'Ugronith-dev-tools-'));
    vi.stubEnv('DEVELOPER_WORKSPACE_ROOT', workspace);
    const service = new RepositoryToolsService();
    const result = await service.createFile({ path: 'blocked.ts', content: 'export {};\n' }, async () => false);
    expect(result.ok).toBe(false);
    await expect(readFile(join(workspace, 'blocked.ts'), 'utf8')).rejects.toThrow();
  });

  it('restores a saved change after a service restart when the file hash still matches', async () => {
    workspace = await mkdtemp(join(tmpdir(), 'Ugronith-dev-tools-'));
    vi.stubEnv('DEVELOPER_WORKSPACE_ROOT', workspace);
    const first = new RepositoryToolsService();
    const created = await first.createFile({ path: 'recoverable.ts', content: 'export const ready = true;\n' }, async () => true, 'task-session');
    const changeId = (created.result as { changeId: string }).changeId;
    const restarted = new RepositoryToolsService();
    await restarted.onModuleInit();
    expect(restarted.changeDetails(changeId, 'task-session')).toMatchObject({ path: 'recoverable.ts', before: '', after: 'export const ready = true;\n' });
    const undone = await restarted.undoChange({}, async () => true, 'task-session');
    expect(undone.ok).toBe(true);
    await expect(readFile(join(workspace, 'recoverable.ts'), 'utf8')).rejects.toThrow();
  });

  it('undoes all changes from a task in reverse order after preflight passes', async () => {
    workspace = await mkdtemp(join(tmpdir(), 'Ugronith-dev-tools-'));
    vi.stubEnv('DEVELOPER_WORKSPACE_ROOT', workspace);
    const service = new RepositoryToolsService();
    const first = await service.createFile({ path: 'task.ts', content: 'export const value = 1;\n' }, async () => true, 'task-session');
    const firstId = (first.result as { changeId: string }).changeId;
    const second = await service.editFile({ path: 'task.ts', oldText: '1', newText: '2' }, async () => true, 'task-session');
    const secondId = (second.result as { changeId: string }).changeId;
    const undone = await service.undoTask([firstId, secondId], async () => true, 'task-session');
    expect(undone.ok).toBe(true);
    await expect(readFile(join(workspace, 'task.ts'), 'utf8')).rejects.toThrow();
  });

  it('does not partially undo a task when preflight detects an external edit', async () => {
    workspace = await mkdtemp(join(tmpdir(), 'Ugronith-dev-tools-'));
    vi.stubEnv('DEVELOPER_WORKSPACE_ROOT', workspace);
    const service = new RepositoryToolsService();
    const first = await service.createFile({ path: 'first.ts', content: 'export {};' }, async () => true, 'task-session');
    const second = await service.createFile({ path: 'second.ts', content: 'export const version = 1;' }, async () => true, 'task-session');
    await writeFile(join(workspace, 'second.ts'), 'export const version = 2;');
    await expect(service.undoTask([(first.result as { changeId: string }).changeId, (second.result as { changeId: string }).changeId], async () => true, 'task-session')).rejects.toThrow(/newer|changed/i);
    expect(await readFile(join(workspace, 'first.ts'), 'utf8')).toBe('export {};');
    expect(await readFile(join(workspace, 'second.ts'), 'utf8')).toBe('export const version = 2;');
  });
});
