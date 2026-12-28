import { describe, expect, it } from 'vitest';
import { SearchService } from './search.service.js';

const enabled = process.env.RUN_SEARCH_PROVIDER_SMOKE === '1' && Boolean(process.env.TAVILY_API_KEY?.trim());

describe.skipIf(!enabled)('live search provider smoke tests', () => {
  it('returns real image results with source links', async () => {
    const results = await new SearchService().searchImages('Show me 8 different CNN architecture diagrams from the internet', undefined, 8);
    expect(results).toHaveLength(8);
    expect(results.every((result) => /^https?:\/\//.test(result.imageUrl) && /^https?:\/\//.test(result.sourceUrl))).toBe(true);
  }, 45_000);

  it('retrieves and extracts real research source pages', async () => {
    const report = await new SearchService().research('latest CNN architecture research papers');
    expect(report.sources.length).toBeGreaterThanOrEqual(5);
    expect(report.sources.some((source) => source.extracted && source.content.trim().length > 100)).toBe(true);
    expect(report.sources.every((source) => /^https?:\/\//.test(source.url))).toBe(true);
  }, 90_000);
});
