import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DeveloperExecutionService } from './developer-execution.service.js';
import { RepositoryToolsService } from './repository-tools.service.js';

let workspace = '';

describe('DeveloperExecutionService', () => {
  afterEach(async () => {
    vi.unstubAllEnvs();
    if (workspace) await rm(workspace, { recursive: true, force: true });
    workspace = '';
  });

  it('does not start a terminal process when approval is denied', async () => {
    workspace = await mkdtemp(join(tmpdir(), 'Ugronith-dev-exec-'));
    vi.stubEnv('DEVELOPER_WORKSPACE_ROOT', workspace);
    const service = new DeveloperExecutionService(new RepositoryToolsService());
    const result = await service.runTerminal({ command: 'node', args: ['--version'] }, async () => false);
    expect(result).toEqual({ ok: false, error: 'The user denied terminal execution.' });
  });

  it('rejects shell expressions before requesting approval', async () => {
    workspace = await mkdtemp(join(tmpdir(), 'Ugronith-dev-exec-'));
    vi.stubEnv('DEVELOPER_WORKSPACE_ROOT', workspace);
    const service = new DeveloperExecutionService(new RepositoryToolsService());
    const approval = vi.fn().mockResolvedValue(true);
    await expect(service.runTerminal({ command: 'node', args: ['--version\nwhoami'] }, approval)).rejects.toThrow(/plain arguments/i);
    expect(approval).not.toHaveBeenCalled();
  });

  it('reports a failed terminal launch after approval without claiming success', async () => {
    workspace = await mkdtemp(join(tmpdir(), 'Ugronith-dev-exec-'));
    vi.stubEnv('DEVELOPER_WORKSPACE_ROOT', workspace);
    const service = new DeveloperExecutionService(new RepositoryToolsService());
    const result = await service.runTerminal({ command: 'Ugronith-command-that-does-not-exist' }, async () => true);
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/could not start the command/i);
  });

  it('publishes the approved executable and working directory before returning real command output', async () => {
    workspace = await mkdtemp(join(tmpdir(), 'Ugronith-dev-exec-'));
    vi.stubEnv('DEVELOPER_WORKSPACE_ROOT', workspace);
    const service = new DeveloperExecutionService(new RepositoryToolsService());
    const started = vi.fn();
    const result = await service.runTerminal({ command: 'node', args: ['--version'] }, async () => true, undefined, started);
    expect(started).toHaveBeenCalledWith({ command: 'node', args: ['--version'], cwd: '.' });
    expect(result.ok).toBe(true);
    expect((result.result as { stdout: string }).stdout).toContain('v');
    expect((result.result as { durationMs: number }).durationMs).toBeGreaterThanOrEqual(0);
  });
});
