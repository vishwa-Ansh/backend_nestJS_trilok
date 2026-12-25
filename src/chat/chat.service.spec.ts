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
    const service = new ChatService(search);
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
    const service = new ChatService(search);
    const stream = await service.openStream(user('What are the latest AI models?'));
    for await (const _delta of stream) { /* Drain the stream. */ }
    expect(search.search).toHaveBeenCalledWith('latest AI models 2026', undefined);
    const finalRequest = JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body)) as { messages: Array<{ content: string }> };
    expect(finalRequest.messages.at(-1)?.content).toContain('https://example.com');
  });

  it('uses the freshness and verification fallback when the classifier incorrectly declines a current question', async () => {
    vi.stubEnv('CHAT_PROVIDER_BASE_URL', 'https://model.example/v1');
    vi.stubEnv('CHAT_PROVIDER_MODEL', 'test-model');
    const fetchMock = vi.fn().mockResolvedValueOnce(providerReply('{"search":false,"confidence":0.99}')).mockResolvedValueOnce(providerReply('Verified answer.'));
    vi.stubGlobal('fetch', fetchMock);
    const search = { search: vi.fn().mockResolvedValue([{ title: 'Official results', url: 'https://example.com', description: 'Results', age: null }]) } as unknown as SearchService;
    const service = new ChatService(search);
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
    const service = new ChatService(search);
    const stream = await service.openStream(user('“pytung” ke baare mein koi famous Python package ya project hai?'));
    for await (const _delta of stream) { /* Drain the stream. */ }
    expect(search.search).toHaveBeenCalledTimes(1);
    expect(search.search).toHaveBeenCalledWith('“pytung” ke baare mein koi famous Python package ya project hai?', undefined);
  });

  it('force searches in manual mode and never searches in disabled mode', async () => {
    vi.stubEnv('CHAT_PROVIDER_BASE_URL', 'https://model.example/v1');
    vi.stubEnv('CHAT_PROVIDER_MODEL', 'test-model');
    const fetchMock = vi.fn().mockImplementation(() => providerReply('Answer.'));
    vi.stubGlobal('fetch', fetchMock);
    const search = { search: vi.fn().mockResolvedValue([]) } as unknown as SearchService;
    const service = new ChatService(search);
    let stream = await service.openStream(user('Research this claim', 'manual'));
    for await (const _delta of stream) { /* Drain the stream. */ }
    expect(search.search).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    search.search.mockClear(); fetchMock.mockClear();
    stream = await service.openStream(user('What is 2 + 2?', 'disabled'));
    for await (const _delta of stream) { /* Drain the stream. */ }
    expect(search.search).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('adds developer-oriented instructions only when Developer Mode is enabled', async () => {
    vi.stubEnv('CHAT_PROVIDER_BASE_URL', 'https://model.example/v1');
    vi.stubEnv('CHAT_PROVIDER_MODEL', 'test-model');
    const fetchMock = vi.fn().mockImplementation(() => providerReply('Answer.'));
    vi.stubGlobal('fetch', fetchMock);
    const search = { search: vi.fn() } as unknown as SearchService;
    const service = new ChatService(search);
    const stream = await service.openStream(user('Review this code.', 'disabled', true));
    for await (const _delta of stream) { /* Drain the stream. */ }
    const request = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)) as { messages: Array<{ content: string }> };
    expect(request.messages[0]?.content).toContain('Developer Mode is enabled');
    expect(search.search).not.toHaveBeenCalled();
  });

  it('continues gracefully when the search provider fails', async () => {
    vi.stubEnv('CHAT_PROVIDER_BASE_URL', 'https://model.example/v1');
    vi.stubEnv('CHAT_PROVIDER_MODEL', 'test-model');
    const fetchMock = vi.fn().mockResolvedValueOnce(providerReply('{"search":true}')).mockResolvedValueOnce(providerReply('Live verification was unavailable.'));
    vi.stubGlobal('fetch', fetchMock);
    const search = { search: vi.fn().mockRejectedValue(new Error('offline')) } as unknown as SearchService;
    const service = new ChatService(search);
    const stream = await service.openStream(user('What changed in the latest release?'));
    for await (const _delta of stream) { /* Drain the stream. */ }
    const finalRequest = JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body)) as { messages: Array<{ content: string }> };
    expect(finalRequest.messages[0]?.content).toContain('search provider failed');
  });
});
