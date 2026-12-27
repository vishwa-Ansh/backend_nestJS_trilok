import { afterEach, describe, expect, it, vi } from 'vitest';
import { DeveloperOrchestratorService } from './developer-orchestrator.service.js';
import type { RepositoryToolsService } from './repository-tools.service.js';
import type { DeveloperExecutionService } from './developer-execution.service.js';
import type { DeveloperApprovalsService } from './developer-approvals.service.js';
import type { SearchService } from '../search/search.service.js';

const reply = (message: Record<string, unknown>) => new Response(JSON.stringify({ choices: [{ message }] }), { headers: { 'Content-Type': 'application/json' } });

describe('DeveloperOrchestratorService', () => {
  afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });
  const workspaceId = '12345678-1234-4234-8234-123456789abc';

  it('sends repository inspection tools to the model, executes a requested tool, then returns the final response', async () => {
    vi.stubEnv('CHAT_PROVIDER_BASE_URL', 'https://model.example/v1');
    vi.stubEnv('CHAT_PROVIDER_MODEL', 'test-model');
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(reply({ role: 'assistant', content: null, tool_calls: [{ id: 'call-1', function: { name: 'list_files', arguments: '{"path":".","limit":10}' } }] }))
      .mockResolvedValueOnce(reply({ role: 'assistant', content: 'I inspected the project files.' }));
    vi.stubGlobal('fetch', fetchMock);
    const repository = { withWorkspace: (_: unknown, callback: () => unknown) => callback(), context: vi.fn().mockResolvedValue({ projectName: 'demo' }), listFiles: vi.fn().mockResolvedValue({ files: [{ path: 'src/main.ts', type: 'file' }] }) };
    const service = new DeveloperOrchestratorService(repository as unknown as RepositoryToolsService, {} as DeveloperExecutionService, {} as DeveloperApprovalsService, {} as SearchService, { begin: vi.fn().mockResolvedValue(undefined), record: vi.fn().mockResolvedValue(undefined) } as never);
    const input = { developerModeEnabled: true, developerWorkspaceId: workspaceId, webSearchMode: 'disabled', messages: [{ role: 'user', content: 'Inspect this project.' }] } as never;
    const events: unknown[] = [];
    const answer = await service.run(input, undefined, undefined, (event) => events.push(event), { userId: 1 });
    expect(answer).toContain('inspected');
    expect(repository.listFiles).toHaveBeenCalledWith({ path: '.', limit: 10, recursive: false });
    expect(events).toContainEqual({ type: 'workspace_activity', label: 'Opening folder .', path: '.' });
    const firstRequest = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)) as { tools: Array<{ function: { name: string } }>; messages: Array<{ content?: string }> };
    expect(firstRequest.tools.some(({ function: tool }) => tool.name === 'read_file')).toBe(true);
    expect(firstRequest.tools.some(({ function: tool }) => tool.name === 'web_search')).toBe(false);
    expect(firstRequest.messages[0]?.content).toContain('Developer Mode is enabled');
  });

  it('enables the web search tool only when Web Search is enabled', async () => {
    vi.stubEnv('CHAT_PROVIDER_BASE_URL', 'https://model.example/v1');
    vi.stubEnv('CHAT_PROVIDER_MODEL', 'test-model');
    const fetchMock = vi.fn().mockResolvedValue(reply({ role: 'assistant', content: 'Done.' }));
    vi.stubGlobal('fetch', fetchMock);
    const service = new DeveloperOrchestratorService({ withWorkspace: (_: unknown, callback: () => unknown) => callback(), context: vi.fn().mockResolvedValue({ projectName: 'demo' }) } as never, {} as never, {} as never, {} as never, { begin: vi.fn().mockResolvedValue(undefined), record: vi.fn().mockResolvedValue(undefined) } as never);
    await service.run({ developerModeEnabled: true, developerWorkspaceId: workspaceId, webSearchMode: 'automatic', messages: [{ role: 'user', content: 'Review this task.' }] } as never, undefined, undefined, undefined, { userId: 1 });
    const request = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)) as { tools: Array<{ function: { name: string } }> };
    expect(request.tools.some(({ function: tool }) => tool.name === 'web_search')).toBe(true);
  });

  it('continues after a model returns more than six tools in one batch', async () => {
    vi.stubEnv('CHAT_PROVIDER_BASE_URL', 'https://model.example/v1');
    vi.stubEnv('CHAT_PROVIDER_MODEL', 'test-model');
    const toolCalls = Array.from({ length: 7 }, (_, index) => ({ id: `list-${index}`, function: { name: 'list_files', arguments: JSON.stringify({ path: `src/${index}`, limit: 10 }) } }));
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(reply({ role: 'assistant', content: null, tool_calls: toolCalls }))
      .mockResolvedValueOnce(reply({ role: 'assistant', content: 'I inspected all requested folders.' }));
    vi.stubGlobal('fetch', fetchMock);
    const repository = { withWorkspace: (_: unknown, callback: () => unknown) => callback(), context: vi.fn().mockResolvedValue({ projectName: 'demo' }), listFiles: vi.fn().mockResolvedValue({ files: [] }) };
    const service = new DeveloperOrchestratorService(repository as never, {} as never, {} as never, {} as never, { begin: vi.fn().mockResolvedValue(undefined), record: vi.fn().mockResolvedValue(undefined) } as never);
    const answer = await service.run({ developerModeEnabled: true, developerWorkspaceId: workspaceId, webSearchMode: 'disabled', messages: [{ role: 'user', content: 'Inspect these folders.' }] } as never, undefined, undefined, undefined, { userId: 1 });
    expect(answer).toContain('inspected all requested folders');
    expect(repository.listFiles).toHaveBeenCalledTimes(7);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
