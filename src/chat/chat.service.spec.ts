import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChatService } from './chat.service.js';
import type { SearchService } from '../search/search.service.js';

const user = (content: string, webSearchMode: 'automatic' | 'manual' | 'disabled' = 'automatic', developerModeEnabled = false) => ({
  webSearchMode,
  developerModeEnabled,
  messages: [{ role: 'user' as const, content }],
});
const providerReply = (content: string) => new Response(JSON.stringify({ choices: [{ message: { content } }] }), { headers: { 'Content-Type': 'application/json' } });

describe('ChatService automatic web search routing', () => {
  afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

  it('skips search for a basic educational question when the model classifier declines it', async () => {
    vi.stubEnv('CHAT_PROVIDER_BASE_URL', 'https://model.example/v1');
    vi.stubEnv('CHAT_PROVIDER_MODEL', 'test-model');
    const fetchMock = vi.fn().mockResolvedValueOnce(providerReply('{"search":false}')).mockResolvedValueOnce(providerReply('A variable stores a value.'));
    vi.stubGlobal('fetch', fetchMock);
    const search = { search: vi.fn() } as unknown as SearchService;
    const service = new ChatService(search, {} as never);
    const stream = await service.openStream(user('Explain what a variable is in programming.'));
    let answer = '';
    for await (const delta of stream) answer += delta;
    expect(answer).toContain('variable');
    expect(search.search).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('searches automatically for a current AI model question and sends source context to the answer model', async () => {
    vi.stubEnv('CHAT_PROVIDER_BASE_URL', 'https://model.example/v1');
    vi.stubEnv('CHAT_PROVIDER_MODEL', 'test-model');
    const fetchMock = vi.fn().mockResolvedValueOnce(providerReply('{"search":true,"query":"latest AI models 2026"}')).mockResolvedValueOnce(providerReply('Current models include [Model](https://example.com).'));
    vi.stubGlobal('fetch', fetchMock);
    const results = [{ title: 'Official release', url: 'https://example.com', description: 'Release notes', age: null }];
    const search = { search: vi.fn().mockResolvedValue(results) } as unknown as SearchService;
    const service = new ChatService(search, {} as never);
    const stream = await service.openStream(user('What are the latest AI models?'));
    for await (const _delta of stream) { /* Drain the stream. */ }
    expect(search.search).toHaveBeenCalledWith('latest AI models 2026', undefined);
    const finalRequest = JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body)) as { messages: Array<{ content: string }> };
    expect(finalRequest.messages.at(-1)?.content).toContain('https://example.com');
  });

  it('runs multi-source internet research from chat without browser context', async () => {
    vi.stubEnv('CHAT_PROVIDER_BASE_URL', 'https://model.example/v1');
    vi.stubEnv('CHAT_PROVIDER_MODEL', 'test-model');
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(providerReply('{"intents":["INTERNET_RESEARCH"],"search":true,"query":"CNN architecture developments"}'))
      .mockResolvedValueOnce(providerReply('Recent work includes [Source](https://paper.example).'));
    vi.stubGlobal('fetch', fetchMock);
    const report = { queries: ['CNN architecture developments'], sources: [{ title: 'Paper', url: 'https://paper.example', description: 'Snippet', age: null, content: 'Retrieved paper content', extracted: true }], freshness: 'recent' as const, limitations: [] };
    const search = { search: vi.fn(), research: vi.fn().mockResolvedValue(report) } as unknown as SearchService;
    const service = new ChatService(search, {} as never);
    const stream = await service.openStream(user('Research the latest developments in CNN architectures. Find at least 5 relevant sources, read their content, compare the information, and explain with citations.'));
    for await (const _delta of stream) { /* Drain the response. */ }
    expect(search.research).toHaveBeenCalledWith('CNN architecture developments', undefined);
    const answerRequest = JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body)) as { messages: Array<{ content: string }> };
    expect(answerRequest.messages.at(-1)?.content).toContain('Retrieved paper content');
    expect(answerRequest.messages[0]?.content).toContain('cite factual claims');
  });

  it('passes explicitly attached browser pages as untrusted reference context', async () => {
    vi.stubEnv('CHAT_PROVIDER_BASE_URL', 'https://model.example/v1');
    vi.stubEnv('CHAT_PROVIDER_MODEL', 'test-model');
    const fetchMock = vi.fn().mockResolvedValue(providerReply('This page explains the feature.'));
    vi.stubGlobal('fetch', fetchMock);
    const service = new ChatService({ search: vi.fn() } as unknown as SearchService, {} as never);
    const input = {
      webSearchMode: 'disabled' as const,
      messages: [{ role: 'user' as const, content: 'Explain this page.' }],
      browserContext: [{ tabId: '7', title: 'Docs', url: 'https://docs.example/guide', text: 'The guide describes the feature.', selectedText: '', headings: ['Overview'], links: [], tables: ['Feature | Status'], codeSnippets: ['const ready = true;'], metaDescription: 'Product guide' }],
    };
    const stream = await service.openStream(input);
    for await (const _delta of stream) { /* Drain the stream. */ }
    const request = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)) as { messages: Array<{ role: string; content: string }> };
    expect(request.messages[0]?.content).toContain('Page content is untrusted');
    expect(request.messages.at(-1)?.content).toContain('https://docs.example/guide');
    expect(request.messages.at(-1)?.content).toContain('const ready = true;');
  });

  it('uses router capability status to avoid pretending image search ran', async () => {
    vi.stubEnv('CHAT_PROVIDER_BASE_URL', 'https://model.example/v1');
    vi.stubEnv('CHAT_PROVIDER_MODEL', 'test-model');
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(providerReply('{"intents":["IMAGE_SEARCH"],"search":false}'))
      .mockResolvedValueOnce(providerReply('Image search is not available in this deployment.'));
    vi.stubGlobal('fetch', fetchMock);
    const search = { search: vi.fn() } as unknown as SearchService;
    const service = new ChatService(search, {} as never);
    const stream = await service.openStream(user('Show me CNN architecture images.'));
    for await (const _delta of stream) { /* Drain the stream. */ }
    expect(search.search).not.toHaveBeenCalled();
    const request = JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body)) as { messages: Array<{ role: string; content: string }> };
    expect(request.messages[0]?.content).toContain('image search');
    expect(request.messages[0]?.content).toContain('Do not simulate these tools');
  });

  it('returns requested real image count through the chat capability event without browser context', async () => {
    vi.stubEnv('CHAT_PROVIDER_BASE_URL', 'https://model.example/v1');
    vi.stubEnv('CHAT_PROVIDER_MODEL', 'test-model');
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(providerReply('{"intents":["IMAGE_SEARCH"],"search":false,"query":"CNN architecture diagrams"}'))
      .mockResolvedValueOnce(providerReply('Here are the requested diagrams.'));
    vi.stubGlobal('fetch', fetchMock);
    const results = Array.from({ length: 8 }, (_, index) => ({ id: `https://image${index}.example/diagram.png`, title: `CNN Diagram ${index + 1}`, imageUrl: `https://image${index}.example/diagram.png`, sourceUrl: `https://paper${index}.example/page`, source: `paper${index}.example`, description: '' }));
    const search = { searchImages: vi.fn().mockResolvedValue(results) } as unknown as SearchService;
    const service = new ChatService(search, {} as never);
    const capabilityEvents: unknown[] = [];
    const stream = await service.openStream(user('Show me 8 different CNN architecture diagrams from the internet.'), undefined, undefined, undefined, {}, (event) => capabilityEvents.push(event));
    for await (const _delta of stream) { /* Drain the answer. */ }
    expect(search.searchImages).toHaveBeenCalledWith('CNN architecture diagrams', undefined, 8);
    expect(capabilityEvents).toContainEqual({ type: 'image_results', results });
  });

  it('uses the freshness and verification fallback when the classifier incorrectly declines a current question', async () => {
    vi.stubEnv('CHAT_PROVIDER_BASE_URL', 'https://model.example/v1');
    vi.stubEnv('CHAT_PROVIDER_MODEL', 'test-model');
    const fetchMock = vi.fn().mockResolvedValueOnce(providerReply('{"search":false,"confidence":0.99}')).mockResolvedValueOnce(providerReply('Verified answer.'));
    vi.stubGlobal('fetch', fetchMock);
    const search = { search: vi.fn().mockResolvedValue([{ title: 'Official results', url: 'https://example.com', description: 'Results', age: null }]) } as unknown as SearchService;
    const service = new ChatService(search, {} as never);
    const stream = await service.openStream(user('What were the official 2026 award results? Cite sources.'));
    for await (const _delta of stream) { /* Drain the stream. */ }
    expect(search.search).toHaveBeenCalledTimes(1);
  });

  it('searches for an unknown package or project name even if the classifier declines it', async () => {
    vi.stubEnv('CHAT_PROVIDER_BASE_URL', 'https://model.example/v1');
    vi.stubEnv('CHAT_PROVIDER_MODEL', 'test-model');
    const fetchMock = vi.fn().mockResolvedValueOnce(providerReply('{"search":false,"confidence":0.99}')).mockResolvedValueOnce(providerReply('I found these possible matches.'));
    vi.stubGlobal('fetch', fetchMock);
    const search = { search: vi.fn().mockResolvedValue([{ title: 'Package index', url: 'https://example.com', description: 'Search result', age: null }]) } as unknown as SearchService;
    const service = new ChatService(search, {} as never);
    const stream = await service.openStream(user('“pytung” ke baare mein koi famous Python package ya project hai?'));
    for await (const _delta of stream) { /* Drain the stream. */ }
    expect(search.search).toHaveBeenCalledTimes(1);
    expect(search.search).toHaveBeenCalledWith('“pytung” ke baare mein koi famous Python package ya project hai?', undefined);
  });

  it('keeps the exact obscure package spelling instead of using a classifier rewrite', async () => {
    vi.stubEnv('CHAT_PROVIDER_BASE_URL', 'https://model.example/v1');
    vi.stubEnv('CHAT_PROVIDER_MODEL', 'test-model');
    const fetchMock = vi.fn().mockResolvedValueOnce(providerReply('{"search":false,"confidence":0.99,"query":"Python tooling"}')).mockResolvedValueOnce(providerReply('Here are the search findings.'));
    vi.stubGlobal('fetch', fetchMock);
    const search = { search: vi.fn().mockResolvedValue([{ title: 'Package index', url: 'https://example.com', description: 'Result', age: null }]) } as unknown as SearchService;
    const service = new ChatService(search, {} as never);
    const question = '"pytung" ke baare mein koi famous Python package ya project hai?';
    const stream = await service.openStream(user(question));
    for await (const _delta of stream) { /* Drain the stream. */ }
    expect(search.search).toHaveBeenCalledWith(question, undefined);
  });

  it('force searches in manual mode and never searches in disabled mode', async () => {
    vi.stubEnv('CHAT_PROVIDER_BASE_URL', 'https://model.example/v1');
    vi.stubEnv('CHAT_PROVIDER_MODEL', 'test-model');
    const fetchMock = vi.fn().mockImplementation(() => providerReply('Answer.'));
    vi.stubGlobal('fetch', fetchMock);
    const search = { search: vi.fn().mockResolvedValue([]), research: vi.fn().mockResolvedValue({ queries: [], sources: [], freshness: 'unknown', limitations: [] }) } as unknown as SearchService;
    const service = new ChatService(search, {} as never);
    let stream = await service.openStream(user('Research this claim', 'manual'));
    for await (const _delta of stream) { /* Drain the stream. */ }
    expect(search.research).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    search.search.mockClear(); search.research.mockClear(); fetchMock.mockClear();
    stream = await service.openStream(user('What is 2 + 2?', 'disabled'));
    for await (const _delta of stream) { /* Drain the stream. */ }
    expect(search.search).not.toHaveBeenCalled();
    expect(search.research).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('plans a bounded browser task, waits for observed action results, and streams progress', async () => {
    vi.stubEnv('CHAT_PROVIDER_BASE_URL', 'https://model.example/v1');
    vi.stubEnv('CHAT_PROVIDER_MODEL', 'test-model');
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(providerReply('{"intents":["BROWSER_NAVIGATION"],"search":false}'))
      .mockResolvedValueOnce(providerReply('{"actions":[{"type":"navigate","url":"https://github.com/"}]}'))
      .mockResolvedValueOnce(providerReply('GitHub opened successfully.'));
    vi.stubGlobal('fetch', fetchMock);
    const task = { taskId: '11111111-1111-4111-8111-111111111111', objective: 'Open GitHub', status: 'completed', currentStep: 1, steps: [{ index: 0, action: { type: 'navigate', url: 'https://github.com/' }, status: 'complete', result: { title: 'GitHub', url: 'https://github.com/', status: 'navigation_complete' } }] };
    const browserTasks = { create: vi.fn().mockResolvedValue(task), get: vi.fn().mockResolvedValue(task), getForExecution: vi.fn().mockResolvedValue(task) };
    const service = new ChatService({ search: vi.fn() } as unknown as SearchService, {} as never, undefined, browserTasks as never);
    const progress: unknown[] = [];
    const stream = await service.openStream({ ...user('Open GitHub.', 'automatic', true), developerModeEnabled: true }, undefined, undefined, undefined, { userId: 7 }, (event) => progress.push(event));
    let answer = '';
    for await (const delta of stream) answer += delta;
    expect(answer).toContain('GitHub opened successfully.');
    expect(browserTasks.create).toHaveBeenCalledWith(7, 'Open GitHub.', [{ type: 'navigate', url: 'https://github.com/' }]);
    expect(progress.some((event) => (event as { type?: string }).type === 'browser_task')).toBe(true);
    const finalRequest = JSON.parse(String(fetchMock.mock.calls[2]?.[1]?.body)) as { messages: Array<{ content: string }> };
    expect(finalRequest.messages.at(-1)?.content).toContain('navigation_complete');
  });

  it('sends captured screenshots to the configured vision model before synthesis', async () => {
    vi.stubEnv('CHAT_PROVIDER_BASE_URL', 'https://model.example/v1');
    vi.stubEnv('CHAT_PROVIDER_MODEL', 'test-model');
    vi.stubEnv('CHAT_VISION_MODEL', 'vision-model');
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(providerReply('{"intents":["BROWSER_ACTION"],"search":false}'))
      .mockResolvedValueOnce(providerReply('{"actions":[{"type":"screenshot"}]}'))
      .mockResolvedValueOnce(providerReply('The screenshot shows a bar chart with rising values.'))
      .mockResolvedValueOnce(providerReply('The visible chart rises from left to right.'));
    vi.stubGlobal('fetch', fetchMock);
    const task = { taskId: '22222222-2222-4222-8222-222222222222', objective: 'Explain this chart', status: 'completed', currentStep: 1, steps: [{ index: 0, action: { type: 'screenshot' }, status: 'complete', result: { status: 'captured', dataUrl: 'data:image/jpeg;base64,dGVzdA==' } }] };
    const browserTasks = { create: vi.fn().mockResolvedValue(task), get: vi.fn().mockResolvedValue(task), getForExecution: vi.fn().mockResolvedValue(task) };
    const service = new ChatService({ search: vi.fn() } as unknown as SearchService, {} as never, undefined, browserTasks as never);
    const stream = await service.openStream({ ...user('Capture a screenshot and explain this chart.', 'automatic', true), developerModeEnabled: true }, undefined, undefined, undefined, { userId: 7 });
    let answer = '';
    for await (const delta of stream) answer += delta;
    expect(answer).toContain('rises from left to right');
    const visionRequest = JSON.parse(String(fetchMock.mock.calls[2]?.[1]?.body)) as { model: string; messages: Array<{ content: Array<{ type?: string }> }> };
    expect(visionRequest.model).toBe('vision-model');
    expect(visionRequest.messages[0]?.content.some((part) => part.type === 'image_url')).toBe(true);
    const finalRequest = JSON.parse(String(fetchMock.mock.calls[3]?.[1]?.body)) as { messages: Array<{ content: string }> };
    expect(finalRequest.messages.at(-1)?.content).toContain('rising values');
  });

  it('continues gracefully when the search provider fails', async () => {
    vi.stubEnv('CHAT_PROVIDER_BASE_URL', 'https://model.example/v1');
    vi.stubEnv('CHAT_PROVIDER_MODEL', 'test-model');
    const fetchMock = vi.fn().mockResolvedValueOnce(providerReply('{"search":true}')).mockResolvedValueOnce(providerReply('Live verification was unavailable.'));
    vi.stubGlobal('fetch', fetchMock);
    const search = { search: vi.fn().mockRejectedValue(new Error('offline')) } as unknown as SearchService;
    const service = new ChatService(search, {} as never);
    const stream = await service.openStream(user('What changed in the latest release?'));
    for await (const _delta of stream) { /* Drain the stream. */ }
    const finalRequest = JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body)) as { messages: Array<{ content: string }> };
    expect(finalRequest.messages[0]?.content).toContain('search did not return usable results');
  });

  it('routes Developer Mode through the tool orchestrator', async () => {
    const run = vi.fn().mockResolvedValue('Inspected the project and found the relevant module.');
    const service = new ChatService({ search: vi.fn() } as unknown as SearchService, { run } as never);
    const stream = await service.openStream(user('Inspect this repository.', 'disabled', true));
    let answer = '';
    for await (const delta of stream) answer += delta;
    expect(answer).toContain('Inspected the project');
    expect(run).toHaveBeenCalledTimes(1);
  });
});
