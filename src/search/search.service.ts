import { BadGatewayException, Injectable, ServiceUnavailableException } from '@nestjs/common';

export type WebSearchResult = { title: string; url: string; description: string; age: string | null };
type ProviderResult = { title?: string; url?: string; description?: string; content?: string; page_age?: string; published_date?: string };

@Injectable()
export class SearchService {
  private readonly cache = new Map<string, { expiresAt: number; results: WebSearchResult[] }>();
  private readonly pending = new Map<string, Promise<WebSearchResult[]>>();

  async search(query: string, signal?: AbortSignal): Promise<WebSearchResult[]> {
    const key = query.trim().toLowerCase();
    const cached = this.cache.get(key);
    if (cached && cached.expiresAt > Date.now()) return cached.results;
    const existing = this.pending.get(key);
    if (existing) return existing;
    const pending = this.fetchResults(query, signal);
    this.pending.set(key, pending);
    try {
      const results = await pending;
      this.cache.set(key, { results, expiresAt: Date.now() + 5 * 60_000 });
      if (this.cache.size > 200) this.cache.delete(this.cache.keys().next().value!);
      return results;
    } finally { this.pending.delete(key); }
  }

  private async fetchResults(query: string, signal?: AbortSignal): Promise<WebSearchResult[]> {
    const configured = process.env.BRAVE_SEARCH_API_KEY?.trim() ?? '';
    const tavilyKey = process.env.TAVILY_API_KEY?.trim() || (configured.startsWith('tvly-') ? configured : '');
    const braveKey = tavilyKey ? '' : configured;
    if (!tavilyKey && !braveKey) throw new ServiceUnavailableException('Web search is not configured. Set TAVILY_API_KEY or BRAVE_SEARCH_API_KEY on the API server.');
    try {
      let response: Response;
      if (tavilyKey) {
        response = await fetch('https://api.tavily.com/search', {
          method: 'POST',
          headers: { Accept: 'application/json', 'Content-Type': 'application/json', Authorization: `Bearer ${tavilyKey}` },
          body: JSON.stringify({ query, search_depth: 'basic', max_results: 8, include_answer: false }),
          signal: signal ? AbortSignal.any([AbortSignal.timeout(15_000), signal]) : AbortSignal.timeout(15_000),
        });
      } else {
        const url = new URL('https://api.search.brave.com/res/v1/web/search');
        url.searchParams.set('q', query); url.searchParams.set('count', '8'); url.searchParams.set('safesearch', 'moderate'); url.searchParams.set('text_decorations', 'false');
        response = await fetch(url, { headers: { Accept: 'application/json', 'X-Subscription-Token': braveKey }, signal: signal ? AbortSignal.any([AbortSignal.timeout(15_000), signal]) : AbortSignal.timeout(15_000) });
      }
      if (!response.ok) throw new BadGatewayException(`Search provider returned HTTP ${response.status}.`);
      const data = await response.json() as { web?: { results?: ProviderResult[] }; results?: ProviderResult[] };
      return (tavilyKey ? data.results ?? [] : data.web?.results ?? []).flatMap((item) => {
        if (!item.title || !item.url || !/^https?:\/\//i.test(item.url)) return [];
        return [{ title: item.title.slice(0, 300), url: item.url, description: (item.content ?? item.description ?? '').slice(0, 2000), age: item.published_date ?? item.page_age ?? null }];
      });
    } catch (error) {
      if (error instanceof BadGatewayException || error instanceof ServiceUnavailableException) throw error;
      throw new BadGatewayException('Could not reach the web search provider.');
    }
  }
}
