import { afterEach, describe, expect, it, vi } from 'vitest';
import { UniversalIntelligenceRouter } from './universal-intelligence-router.service.js';

const reply = (content: string) => new Response(JSON.stringify({ choices: [{ message: { content } }] }), { headers: { 'Content-Type': 'application/json' } });

describe('UniversalIntelligenceRouter', () => {
  afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

  it('routes mixed image and visual requests without claiming unavailable engines', async () => {
    const router = new UniversalIntelligenceRouter();
    const result = await router.route({ messages: [{ role: 'user', content: 'Find a CNN architecture diagram and explain it.' }], webSearchMode: 'disabled' }, 'test-model');
    expect(result.intents).toEqual(expect.arrayContaining(['IMAGE_SEARCH', 'VISUAL_UNDERSTANDING']));
    expect(result.unavailable).toEqual(expect.arrayContaining(['image search (Tavily is not configured)', 'vision analysis (CHAT_VISION_MODEL is not configured)']));
    expect(result.shouldSearch).toBe(false);
  });

  it('respects disabled web search for image search requests', async () => {
    const result = await new UniversalIntelligenceRouter().route({
      messages: [{ role: 'user', content: 'Find images of mountain cabins.' }],
      webSearchMode: 'disabled',
    }, 'test-model');
    expect(result.intents).toContain('IMAGE_SEARCH');
    expect(result.unavailable).toContain('image search (web search is disabled in chat settings)');
  });

  it('routes direct navigation requests to the browser agent even without a URL', async () => {
    const result = await new UniversalIntelligenceRouter().route({ messages: [{ role: 'user', content: 'Open GitHub.' }], webSearchMode: 'automatic' }, 'test-model');
    expect(result.intents).toContain('BROWSER_NAVIGATION');
  });

  it('identifies combined multi-page, documentation, and current research work', async () => {
    const router = new UniversalIntelligenceRouter();
    const result = await router.route({
      messages: [{ role: 'user', content: 'Compare all shared pages with the latest official documentation.' }],
      webSearchMode: 'disabled',
      browserContext: [{ tabId: '1', url: 'https://example.test', text: 'page' }],
      browserContextMode: 'ALL_SHARED_TABS',
    }, 'test-model');
    expect(result.intents).toEqual(expect.arrayContaining(['MULTI_TAB_READING', 'DOCUMENTATION_READING', 'INTERNET_RESEARCH']));
    expect(result.unavailable).toContain('internet research (web search is disabled in chat settings)');
  });

  it('uses the existing configured model endpoint and combines model intents with rule routing', async () => {
    vi.stubEnv('CHAT_PROVIDER_BASE_URL', 'https://model.example/v1');
    vi.stubEnv('CHAT_PROVIDER_API_KEY', 'test-key');
    const fetchMock = vi.fn().mockResolvedValue(reply('{"intents":["DOCUMENTATION_READING"],"search":true,"query":"official docs"}'));
    vi.stubGlobal('fetch', fetchMock);
    const router = new UniversalIntelligenceRouter();
    const result = await router.route({ messages: [{ role: 'user', content: 'Find a React Native architecture diagram.' }] }, 'test-model');
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(fetchMock.mock.calls[0]?.[1]?.headers).toMatchObject({ Authorization: 'Bearer test-key' });
    expect(result.intents).toEqual(expect.arrayContaining(['IMAGE_SEARCH', 'DOCUMENTATION_READING', 'INTERNET_RESEARCH']));
    expect(result.searchQuery).toBe('official docs');
    expect(result.shouldSearch).toBe(true);
  });

  it('keeps exact named-entity spelling when the model suggests a broader query', async () => {
    vi.stubEnv('CHAT_PROVIDER_BASE_URL', 'https://model.example/v1');
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(reply('{"search":false,"confidence":0.99,"query":"Python tooling"}')));
    const question = 'Is there a famous Python package called pytung?';
    const result = await new UniversalIntelligenceRouter().route({ messages: [{ role: 'user', content: question }] }, 'test-model');
    expect(result.shouldSearch).toBe(true);
    expect(result.searchQuery).toBe(question);
  });

  it('falls back to rules when the classifier provider is unavailable', async () => {
    vi.stubEnv('CHAT_PROVIDER_BASE_URL', 'https://model.example/v1');
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
    const question = 'Find the latest official browser extension API documentation.';
    const result = await new UniversalIntelligenceRouter().route({ messages: [{ role: 'user', content: question }] }, 'test-model');
    expect(result.source).toBe('rules');
    expect(result.intents).toEqual(expect.arrayContaining(['INTERNET_RESEARCH', 'DOCUMENTATION_READING']));
    expect(result.shouldSearch).toBe(true);
    expect(result.searchQuery).toBe(question);
  });
});
