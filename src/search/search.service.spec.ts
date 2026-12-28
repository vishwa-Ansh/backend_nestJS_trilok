import { afterEach, describe, expect, it, vi } from 'vitest';
import { SearchService } from './search.service.js';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

describe('SearchService', () => {
  afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

  it('uses Tavily image search and returns deduplicated images with source attribution', async () => {
    vi.stubEnv('TAVILY_API_KEY', 'test-key');
    const fetchMock = vi.fn().mockResolvedValue(json({
      results: [{ title: 'Architecture guide', url: 'https://docs.example/architecture', images: [{ url: 'https://cdn.example/diagram.png', description: 'System architecture' }] }],
      images: [{ url: 'https://cdn.example/diagram.png', description: 'System architecture', source_url: 'https://docs.example/architecture' }],
    }));
    vi.stubGlobal('fetch', fetchMock);
    const service = new SearchService();
    vi.spyOn(service as any, 'isSafePublicUrl').mockResolvedValue(true);

    const results = await service.searchImages('system architecture diagram');

    expect(fetchMock).toHaveBeenCalledOnce();
    expect(fetchMock.mock.calls[0]?.[0]).toBe('https://api.tavily.com/search');
    expect(JSON.parse(fetchMock.mock.calls[0]?.[1]?.body as string)).toMatchObject({ include_images: true, query: 'system architecture diagram' });
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({ imageUrl: 'https://cdn.example/diagram.png', sourceUrl: 'https://docs.example/architecture', source: 'docs.example' });
  });

  it('uses Brave image search when only a Brave key is configured', async () => {
    vi.stubEnv('BRAVE_SEARCH_API_KEY', 'brave-test-key');
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(json({ results: [{ title: 'Mountain diagram', url: 'https://source.example/page', source: 'source.example', thumbnail: { src: 'https://thumb.example/image.jpg', width: 500, height: 300 }, properties: { url: 'https://image.example/image.jpg', width: 1200, height: 720 } }] })));
    const service = new SearchService();
    vi.spyOn(service as any, 'isSafePublicUrl').mockResolvedValue(true);
    const results = await service.searchImages('mountains', undefined, 8);
    expect(fetch).toHaveBeenCalledOnce();
    expect(String(vi.mocked(fetch).mock.calls[0]?.[0])).toContain('/res/v1/images/search?q=mountains&count=8');
    expect(results[0]).toMatchObject({ title: 'Mountain diagram', imageUrl: 'https://image.example/image.jpg', sourceUrl: 'https://source.example/page', thumbnailUrl: 'https://thumb.example/image.jpg', width: 1200, height: 720 });
  });

  it('does not return unsafe image or attribution URLs', async () => {
    vi.stubEnv('TAVILY_API_KEY', 'test-key');
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(json({ results: [{ title: 'Bad', url: 'http://127.0.0.1/admin', images: [{ url: 'javascript:alert(1)' }] }] })));
    const results = await new SearchService().searchImages('unsafe result');
    expect(results).toEqual([]);
  });

  it('returns a precise provider configuration error when no web provider is configured', async () => {
    vi.stubEnv('TAVILY_API_KEY', '');
    vi.stubEnv('BRAVE_SEARCH_API_KEY', '');
    await expect(new SearchService().search('architecture')).rejects.toMatchObject({ code: 'PROVIDER_NOT_CONFIGURED' });
  });

  it('distinguishes provider authentication failures without exposing the credential', async () => {
    vi.stubEnv('TAVILY_API_KEY', 'secret-test-key');
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(json({ error: 'unauthorized' }, 401)));
    await expect(new SearchService().search('architecture')).rejects.toMatchObject({ code: 'INVALID_API_KEY', message: expect.not.stringContaining('secret-test-key') });
  });

  it('distinguishes provider rate limits', async () => {
    vi.stubEnv('TAVILY_API_KEY', 'test-key');
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(json({ error: 'limited' }, 429)));
    await expect(new SearchService().search('architecture')).rejects.toMatchObject({ code: 'PROVIDER_RATE_LIMITED' });
  });

  it('distinguishes provider timeouts from missing credentials and rejected keys', async () => {
    vi.stubEnv('TAVILY_API_KEY', 'test-key');
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new DOMException('timed out', 'TimeoutError')));
    await expect(new SearchService().search('architecture')).rejects.toMatchObject({ code: 'PROVIDER_TIMEOUT' });
  });

  it('returns an explicit image provider error when no image provider is configured', async () => {
    vi.stubEnv('TAVILY_API_KEY', '');
    vi.stubEnv('BRAVE_SEARCH_API_KEY', '');
    await expect(new SearchService().searchImages('architecture diagram')).rejects.toMatchObject({ code: 'IMAGE_PROVIDER_UNAVAILABLE' });
  });

  it('returns at least five authentic search sources and extracted source content when the provider supplies them', async () => {
    vi.stubEnv('TAVILY_API_KEY', 'test-key');
    const urls = Array.from({ length: 6 }, (_, index) => `https://source${index}.example/paper`);
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => String(input).endsWith('/extract')
      ? json({ results: urls.map((url, index) => ({ url, raw_content: `Full paper content ${index}` })) })
      : json({ results: urls.map((url, index) => ({ title: `Paper ${index}`, url, content: `Snippet ${index}` })) })));
    const service = new SearchService();
    vi.spyOn(service as any, 'isSafePublicUrl').mockResolvedValue(true);
    const report = await service.research('CNN architecture developments');
    expect(report.sources.length).toBeGreaterThanOrEqual(5);
    expect(report.sources.every((source) => source.extracted && source.content.startsWith('Full paper content'))).toBe(true);
    expect(report.sources.every((source) => source.url.startsWith('https://source'))).toBe(true);
  });

  it('runs bounded multi-query research, deduplicates sources, and extracts page content', async () => {
    vi.stubEnv('TAVILY_API_KEY', 'test-key');
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/extract')) return json({ results: [{ url: 'https://docs.example/guide', raw_content: '# Guide\n\nVerified full text.' }] });
      return json({ results: [
        { title: 'Guide', url: 'https://docs.example/guide#intro', content: 'Search excerpt', published_date: '2026-12-01' },
        { title: 'Other', url: 'https://research.example/paper', content: 'Paper excerpt' },
      ] });
    });
    vi.stubGlobal('fetch', fetchMock);
    const service = new SearchService();
    vi.spyOn(service as any, 'isSafePublicUrl').mockResolvedValue(true);

    const report = await service.research('browser integration');

    expect(report.queries).toHaveLength(3);
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(report.sources).toHaveLength(2);
    expect(report.sources[0]).toMatchObject({ url: 'https://docs.example/guide', content: '# Guide Verified full text.', extracted: true });
    expect(report.sources[1]).toMatchObject({ url: 'https://research.example/paper', content: 'Paper excerpt', extracted: false });
  });

  it('reports partial research when extraction fails but search succeeds', async () => {
    vi.stubEnv('TAVILY_API_KEY', 'test-key');
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => String(input).endsWith('/extract')
      ? json({ error: 'extract failed' }, 503)
      : json({ results: [{ title: 'Guide', url: 'https://docs.example/guide', content: 'Useful excerpt' }] }));
    vi.stubGlobal('fetch', fetchMock);
    const service = new SearchService();
    vi.spyOn(service as any, 'isSafePublicUrl').mockResolvedValue(true);

    const report = await service.research('browser integration');

    expect(report.sources).toHaveLength(1);
    expect(report.sources[0]?.content).toBe('Useful excerpt');
    expect(report.limitations).toContain('The search provider returned source snippets, but full-page extraction was unavailable.');
  });

  it('states when Brave search is available but full-page extraction is not', async () => {
    vi.stubEnv('BRAVE_SEARCH_API_KEY', 'brave-test-key');
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(json({ web: { results: [{ title: 'Guide', url: 'https://docs.example/guide', description: 'Search snippet' }] } })));
    const report = await new SearchService().research('browser integration');
    expect(report.sources).toHaveLength(1);
    expect(report.sources[0]).toMatchObject({ content: 'Search snippet', extracted: false });
    expect(report.limitations).toContain('Full-page source extraction requires TAVILY_API_KEY; the report uses provider search snippets.');
  });
});
