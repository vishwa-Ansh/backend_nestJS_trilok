import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RepositoryToolsService } from './repository-tools.service.js';

let workspace = '';
describe('RepositoryToolsService', () => {
  afterEach(async () => {
    vi.unstubAllEnvs();
    if (workspace) await rm(workspace, { recursive: true, force: true });
    workspace = '';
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
});
