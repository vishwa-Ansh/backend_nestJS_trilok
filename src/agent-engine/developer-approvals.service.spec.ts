import { describe, expect, it } from 'vitest';
import { DeveloperApprovalsService } from './developer-approvals.service.js';

describe('DeveloperApprovalsService', () => {
  it('waits for the matching user decision and resolves the pending operation', async () => {
    const service = new DeveloperApprovalsService();
    let requestId = '';
    const pending = service.request({ operation: 'edit_file', summary: 'Edit src/main.ts' }, undefined, (event) => { requestId = event.requestId; });
    expect(requestId).toMatch(/^[0-9a-f-]{36}$/i);
    expect(service.resolve(requestId, true)).toBe(true);
    await expect(pending).resolves.toBe(true);
  });

  it('denies a request when the active chat is cancelled', async () => {
    const service = new DeveloperApprovalsService();
    const controller = new AbortController();
    const pending = service.request({ operation: 'run_terminal', summary: 'Run npm test' }, controller.signal);
    controller.abort();
    await expect(pending).resolves.toBe(false);
  });

  it('does not allow another enabled account to resolve a pending approval', async () => {
    const service = new DeveloperApprovalsService();
    let requestId = '';
    const pending = service.request({ operation: 'run_terminal', summary: 'Run npm test' }, undefined, (event) => { requestId = event.requestId; }, 1);
    expect(service.resolve(requestId, true, 2)).toBe(false);
    expect(service.resolve(requestId, true, 1)).toBe(true);
    await expect(pending).resolves.toBe(true);
  });
});
