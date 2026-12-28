import { HttpException, Injectable, Logger } from '@nestjs/common';
import { isIP } from 'node:net';
import { lookup } from 'node:dns/promises';

export type WebSearchResult = { title: string; url: string; description: string; age: string | null; score?: number; source?: string };
export type ImageSearchResult = { id: string; title: string; imageUrl: string; sourceUrl: string; source: string; description: string; thumbnailUrl?: string; width?: number; height?: number };
export type ResearchSource = WebSearchResult & { content: string; extracted: boolean };
export type ResearchReport = { queries: string[]; sources: ResearchSource[]; freshness: 'recent' | 'mixed' | 'unknown'; limitations: string[] };
type ProviderResult = { title?: string; url?: string; description?: string; content?: string; raw_content?: string | null; score?: number; page_age?: string; published_date?: string; images?: Array<string | { url?: string; description?: string }> };

export type SearchProviderErrorCode = 'PROVIDER_NOT_CONFIGURED' | 'INVALID_API_KEY' | 'PROVIDER_AUTH_FAILED' | 'PROVIDER_RATE_LIMITED' | 'PROVIDER_TIMEOUT' | 'NETWORK_UNAVAILABLE' | 'SEARCH_FAILED' | 'NO_RESULTS' | 'IMAGE_PROVIDER_UNAVAILABLE';
export class SearchProviderError extends HttpException {
  constructor(readonly code: SearchProviderErrorCode, message: string) {
    const status = code === 'PROVIDER_NOT_CONFIGURED' || code === 'IMAGE_PROVIDER_UNAVAILABLE' ? 503 : code === 'PROVIDER_RATE_LIMITED' ? 429 : code === 'PROVIDER_TIMEOUT' ? 504 : 502;
    super({ code, message }, status);
    this.name = 'SearchProviderError';
  }
}

@Injectable()
export class SearchService {
  private readonly logger = new Logger(SearchService.name);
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

  async searchMany(queries: string[], signal?: AbortSignal): Promise<WebSearchResult[]> {
    const normalized = [...new Set(queries.map((query) => query.trim()).filter(Boolean))].slice(0, 4);
    if (!normalized.length) return [];
    const settled = await Promise.allSettled(normalized.map((query) => this.search(query, signal)));
    const results = settled.flatMap((item) => item.status === 'fulfilled' ? item.value : []);
    if (!results.length) {
      const failed = settled.find((item): item is PromiseRejectedResult => item.status === 'rejected');
      if (failed) throw failed.reason;
    }
    return this.deduplicateSources(results);
  }

  async research(query: string, signal?: AbortSignal): Promise<ResearchReport> {
    const queries = this.makeResearchQueries(query);
    const searchResults = await this.searchMany(queries, signal);
    const selected = searchResults.slice(0, 8);
    const limitations: string[] = [];
    if (!this.getTavilyKey()) limitations.push('Full-page source extraction requires TAVILY_API_KEY; the report uses provider search snippets.');
    const extracted = await this.extractPages(selected, query, signal).catch(() => {
      limitations.push('The search provider returned source snippets, but full-page extraction was unavailable.');
      return [];
    });
    const extractedByUrl = new Map(extracted.map((item) => [item.url, item.content]));
    const sources = selected.map((item) => ({ ...item, content: extractedByUrl.get(item.url) || item.description, extracted: extractedByUrl.has(item.url) }));
    const dates = sources.map((source) => Date.parse(source.age ?? '')).filter(Number.isFinite);
    const recent = dates.filter((date) => Date.now() - date < 365 * 24 * 60 * 60_000).length;
    const freshness = !dates.length ? 'unknown' : recent === dates.length ? 'recent' : 'mixed';
    if (!sources.length) limitations.push('NO_RESULTS: no usable sources were returned for these queries.');
    return { queries, sources, freshness, limitations };
  }

  async searchImages(query: string, signal?: AbortSignal, limit = 20): Promise<ImageSearchResult[]> {
    const resultLimit = Math.min(20, Math.max(1, Math.floor(limit)));
    const providerQuery = this.expandImageQuery(query);
    const braveKey = process.env.BRAVE_SEARCH_API_KEY?.trim() ?? '';
    const tavilyKey = this.getTavilyKey();
    if (!tavilyKey && !braveKey) throw new SearchProviderError('IMAGE_PROVIDER_UNAVAILABLE', 'Image search is not configured. Set TAVILY_API_KEY or BRAVE_SEARCH_API_KEY on the backend.');
    if (!tavilyKey && braveKey) return this.searchBraveImages(providerQuery, braveKey, signal, resultLimit);
    let data: {
      results?: ProviderResult[];
      images?: Array<string | { url?: string; description?: string; source_url?: string; width?: number; height?: number }>;
    };
    try {
      data = await this.fetchTavily({ query: providerQuery, search_depth: 'basic', max_results: Math.min(20, Math.max(10, resultLimit)), include_answer: false, include_images: true, include_image_descriptions: true }, signal) as typeof data;
    } catch (error) {
      if (!braveKey || signal?.aborted) throw error;
      this.logger.warn(`image_search_provider_fallback from=Tavily to=Brave reason=${error instanceof SearchProviderError ? error.code : 'SEARCH_FAILED'}`);
      return this.searchBraveImages(providerQuery, braveKey, signal, resultLimit);
    }
    const sourceByImage = new Map<string, ProviderResult>();
    for (const result of data.results ?? []) {
      for (const image of result.images ?? []) {
        const url = typeof image === 'string' ? image : image.url;
        if (url && !sourceByImage.has(url)) sourceByImage.set(url, result);
      }
    }
    const candidates = (data.images ?? []).flatMap((image) => typeof image === 'string'
      ? [{ url: image, description: '', sourceUrl: '' }]
      : image.url ? [{ url: image.url, description: image.description ?? '', sourceUrl: image.source_url ?? '' }] : []);
    for (const [url, result] of sourceByImage) {
      if (!candidates.some((item) => item.url === url)) candidates.push({ url, description: '', sourceUrl: result.url ?? '' });
    }
    const results: ImageSearchResult[] = [];
    const seen = new Set<string>();
    let invalidImageUrl = 0;
    let missingSourceUrl = 0;
    let duplicateImage = 0;
    let unsafeUrl = 0;
    let irrelevantImage = 0;
    for (const candidate of candidates) {
      if (this.isDecorativeImage(candidate.url, candidate.description, sourceByImage.get(candidate.url)?.title)) { irrelevantImage++; continue; }
      const imageUrl = this.normalizeImageUrl(candidate.url);
      const sourceUrl = this.normalizePublicUrl(candidate.sourceUrl) ?? (sourceByImage.get(candidate.url)?.url ? this.normalizePublicUrl(sourceByImage.get(candidate.url)!.url!) : undefined);
      if (!imageUrl) { invalidImageUrl++; continue; }
      if (!sourceUrl) { missingSourceUrl++; continue; }
      if (seen.has(imageUrl)) { duplicateImage++; continue; }
      if (!(await this.isSafePublicUrl(imageUrl)) || !(await this.isSafePublicUrl(sourceUrl))) { unsafeUrl++; continue; }
      seen.add(imageUrl);
      const sourceResult = sourceByImage.get(candidate.url);
      let source = '';
      try { source = new URL(sourceUrl).hostname; } catch { continue; }
      results.push({ id: imageUrl, title: sourceResult?.title?.slice(0, 200) || candidate.description.slice(0, 200) || `Image from ${source}`, imageUrl, sourceUrl, source, description: candidate.description.slice(0, 500) });
      if (results.length >= resultLimit) break;
    }
    this.logger.log(`image_search_complete provider=Tavily returned=${candidates.length} accepted=${results.length} requested=${resultLimit} invalid_image_url=${invalidImageUrl} missing_source_url=${missingSourceUrl} duplicates=${duplicateImage} unsafe_url=${unsafeUrl} decorative_filtered=${irrelevantImage}`);
    if (!results.length && braveKey) {
      this.logger.warn('image_search_provider_fallback from=Tavily to=Brave reason=NO_RESULTS');
      return this.searchBraveImages(providerQuery, braveKey, signal, resultLimit);
    }
    return results;
  }

  private async searchBraveImages(query: string, key: string, signal: AbortSignal | undefined, resultLimit: number): Promise<ImageSearchResult[]> {
    const url = new URL('https://api.search.brave.com/res/v1/images/search');
    url.searchParams.set('q', query);
    url.searchParams.set('count', String(resultLimit));
    url.searchParams.set('safesearch', 'strict');
    let response: Response;
    try {
      response = await fetch(url, { headers: { Accept: 'application/json', 'X-Subscription-Token': key }, signal: signal ? AbortSignal.any([AbortSignal.timeout(20_000), signal]) : AbortSignal.timeout(20_000) });
    } catch (error) {
      if (signal?.aborted) throw signal.reason ?? error;
      const timedOut = error instanceof DOMException && error.name === 'TimeoutError';
      const code: SearchProviderErrorCode = timedOut ? 'PROVIDER_TIMEOUT' : 'NETWORK_UNAVAILABLE';
      this.logger.warn(`search_provider_failure provider=Brave operation=images code=${code}`);
      throw new SearchProviderError(code, timedOut ? 'Brave image search timed out.' : 'Could not reach Brave image search; check backend network access.');
    }
    if (!response.ok) {
      const code: SearchProviderErrorCode = response.status === 401 ? 'INVALID_API_KEY' : response.status === 403 || response.status === 400 ? 'PROVIDER_AUTH_FAILED' : [429, 432, 433].includes(response.status) ? 'PROVIDER_RATE_LIMITED' : 'SEARCH_FAILED';
      this.logger.warn(`search_provider_failure provider=Brave operation=images status=${response.status} code=${code}`);
      const message = code === 'INVALID_API_KEY' ? 'Brave rejected the API key.' : code === 'PROVIDER_AUTH_FAILED' ? 'Brave image search is not enabled for this API key or plan.' : code === 'PROVIDER_RATE_LIMITED' ? 'Brave image search rate limit or quota reached.' : `Brave image search failed (HTTP ${response.status}).`;
      throw new SearchProviderError(code, message);
    }
    const data = await response.json() as { results?: Array<{ title?: string; url?: string; source?: string; thumbnail?: { src?: string; width?: number; height?: number }; properties?: { url?: string; width?: number; height?: number }; meta_url?: { hostname?: string } }> };
    const output: ImageSearchResult[] = [];
    const seen = new Set<string>();
    let invalidImageUrl = 0;
    let missingSourceUrl = 0;
    let duplicateImage = 0;
    let unsafeUrl = 0;
    let irrelevantImage = 0;
    for (const item of data.results ?? []) {
      if (this.isDecorativeImage(item.properties?.url ?? item.thumbnail?.src ?? '', item.title, item.title)) { irrelevantImage++; continue; }
      const imageUrl = this.normalizeImageUrl(item.properties?.url ?? item.thumbnail?.src ?? '');
      const sourceUrl = this.normalizePublicUrl(item.url ?? '');
      if (!imageUrl) { invalidImageUrl++; continue; }
      if (!sourceUrl) { missingSourceUrl++; continue; }
      if (seen.has(imageUrl)) { duplicateImage++; continue; }
      if (!(await this.isSafePublicUrl(imageUrl)) || !(await this.isSafePublicUrl(sourceUrl))) { unsafeUrl++; continue; }
      seen.add(imageUrl);
      let source = item.meta_url?.hostname ?? item.source;
      try { source ||= new URL(sourceUrl).hostname; } catch { continue; }
      output.push({ id: imageUrl, title: item.title?.slice(0, 200) || `Image from ${source}`, imageUrl, sourceUrl, source, description: '', thumbnailUrl: item.thumbnail?.src, width: item.properties?.width ?? item.thumbnail?.width, height: item.properties?.height ?? item.thumbnail?.height });
      if (output.length === resultLimit) break;
    }
    this.logger.log(`image_search_complete provider=Brave returned=${data.results?.length ?? 0} accepted=${output.length} requested=${resultLimit} invalid_image_url=${invalidImageUrl} missing_source_url=${missingSourceUrl} duplicates=${duplicateImage} unsafe_url=${unsafeUrl} decorative_filtered=${irrelevantImage}`);
    return output;
  }

  private async extractPages(results: WebSearchResult[], query: string, signal?: AbortSignal): Promise<Array<{ url: string; content: string }>> {
    const tavilyKey = this.getTavilyKey();
    if (!tavilyKey) return [];
    const urls = (await Promise.all(results.map(async (result) => await this.isSafePublicUrl(result.url) ? result.url : undefined))).filter((url): url is string => Boolean(url)).slice(0, 8);
    if (!urls.length) return [];
    const data = await this.fetchTavily({ urls, query, extract_depth: 'basic', format: 'markdown', include_images: false }, signal, 'extract') as { results?: Array<{ url?: string; raw_content?: string | null; content?: string }> };
    return (data.results ?? []).flatMap((item) => {
      const url = item.url ? this.normalizePublicUrl(item.url) : undefined;
      const content = item.raw_content ?? item.content;
      return url && typeof content === 'string' && content.trim() ? [{ url, content: this.cleanExtractedText(content).slice(0, 12_000) }] : [];
    });
  }

  private makeResearchQueries(query: string) {
    const base = query.trim().slice(0, 250);
    const variants = [base, `${base} official documentation`, `${base} research findings evidence`];
    return [...new Set(variants)].slice(0, 3);
  }

  private deduplicateSources(results: WebSearchResult[]) {
    const seen = new Set<string>();
    return results.flatMap((result) => {
      const url = this.normalizePublicUrl(result.url);
      if (!url) return [];
      const normalized = new URL(url);
      normalized.hash = '';
      normalized.search = '';
      const key = normalized.toString().replace(/\/$/, '').toLowerCase();
      if (seen.has(key)) return [];
      seen.add(key);
      let source = result.source;
      try { source ||= new URL(url).hostname; } catch { /* URL has already been validated. */ }
      return [{ ...result, url: normalized.toString(), source }];
    });
  }

  private getTavilyKey() {
    const configured = process.env.BRAVE_SEARCH_API_KEY?.trim() ?? '';
    return process.env.TAVILY_API_KEY?.trim() || (configured.startsWith('tvly-') ? configured : '');
  }

  private async fetchTavily(body: Record<string, unknown>, signal?: AbortSignal, endpoint: 'search' | 'extract' = 'search') {
    const key = this.getTavilyKey();
    if (!key) throw new SearchProviderError('PROVIDER_NOT_CONFIGURED', 'Tavily is not configured on the backend. Set TAVILY_API_KEY.');
    let response: Response;
    try {
      response = await fetch(`https://api.tavily.com/${endpoint}`, {
        method: 'POST', headers: { Accept: 'application/json', 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
        body: JSON.stringify(body), signal: signal ? AbortSignal.any([AbortSignal.timeout(20_000), signal]) : AbortSignal.timeout(20_000),
      });
    } catch (error) {
      if (signal?.aborted) throw signal.reason ?? error;
      const timedOut = error instanceof DOMException && error.name === 'TimeoutError';
      this.logger.warn(`search_provider_failure provider=Tavily operation=${endpoint} code=${timedOut ? 'PROVIDER_TIMEOUT' : 'NETWORK_UNAVAILABLE'}`);
      throw new SearchProviderError(timedOut ? 'PROVIDER_TIMEOUT' : 'NETWORK_UNAVAILABLE', timedOut ? 'Tavily search timed out.' : 'Could not reach Tavily; check backend network access.');
    }
    if (!response.ok) {
      const code: SearchProviderErrorCode = response.status === 401 ? 'INVALID_API_KEY' : response.status === 403 ? 'PROVIDER_AUTH_FAILED' : [429, 432, 433].includes(response.status) ? 'PROVIDER_RATE_LIMITED' : 'SEARCH_FAILED';
      this.logger.warn(`search_provider_failure provider=Tavily operation=${endpoint} status=${response.status} code=${code}`);
      if (code === 'INVALID_API_KEY') throw new SearchProviderError(code, 'Tavily rejected the API key.');
      if (code === 'PROVIDER_AUTH_FAILED') throw new SearchProviderError(code, 'Tavily denied access; check account access and permissions.');
      if (code === 'PROVIDER_RATE_LIMITED') throw new SearchProviderError(code, 'Tavily rate limit or quota reached.');
      throw new SearchProviderError(code, `Tavily request failed (HTTP ${response.status}).`);
    }
    return response.json() as Promise<unknown>;
  }

  private normalizePublicUrl(value: string) {
    try {
      const url = new URL(value);
      if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password || this.isBlockedHostname(url.hostname)) return undefined;
      return url.toString();
    } catch { return undefined; }
  }

  private normalizeImageUrl(value: string) {
    const normalized = this.normalizePublicUrl(value);
    return normalized && new URL(normalized).protocol === 'https:' ? normalized : undefined;
  }

  private expandImageQuery(query: string) {
    return /\bcnn\b/i.test(query) && /\b(architecture|diagram|network|model)\b/i.test(query)
      ? `${query} convolutional neural network architecture diagram LeNet AlexNet VGG ResNet`
      : query;
  }

  private isDecorativeImage(imageUrl: string, description = '', title = '') {
    const candidate = `${imageUrl} ${description} ${title}`.toLowerCase();
    return /\b(gravatar|avatar|profile[_-]?(?:pic|photo|image)|favicon|logo|icon)\b/.test(candidate);
  }

  private isBlockedHostname(hostname: string) {
    const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host === 'metadata.google.internal') return true;
    if (isIP(host) === 4) {
      const parts = host.split('.').map(Number);
      return parts[0] === 0 || parts[0] === 10 || parts[0] === 127 || (parts[0] === 169 && parts[1] === 254) || (parts[0] === 172 && parts[1]! >= 16 && parts[1]! <= 31) || (parts[0] === 192 && parts[1] === 168);
    }
    if (isIP(host) === 6) return host === '::1' || host === '::' || /^f[cd]/i.test(host) || /^fe[89ab]/i.test(host);
    return false;
  }

  private async isSafePublicUrl(value: string) {
    const normalized = this.normalizePublicUrl(value);
    if (!normalized) return false;
    const hostname = new URL(normalized).hostname;
    if (isIP(hostname)) return !this.isBlockedHostname(hostname);
    try {
      const addresses = await lookup(hostname, { all: true, verbatim: true });
      return addresses.length > 0 && addresses.every(({ address }) => !this.isBlockedHostname(address));
    } catch { return false; }
  }

  private cleanExtractedText(value: string) {
    return value.replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, ' ').replace(/<style\b[^>]*>[\s\S]*?<\/style\s*>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  }

  private async fetchResults(query: string, signal?: AbortSignal): Promise<WebSearchResult[]> {
    const configured = process.env.BRAVE_SEARCH_API_KEY?.trim() ?? '';
    const tavilyKey = this.getTavilyKey();
    const braveKey = tavilyKey ? '' : configured;
    if (!tavilyKey && !braveKey) throw new SearchProviderError('PROVIDER_NOT_CONFIGURED', 'Web search is not configured. Set TAVILY_API_KEY or BRAVE_SEARCH_API_KEY on the API server.');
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
      if (!response.ok) {
        const provider = tavilyKey ? 'Tavily' : 'Brave';
        const code: SearchProviderErrorCode = response.status === 401 ? 'INVALID_API_KEY' : response.status === 403 ? 'PROVIDER_AUTH_FAILED' : [429, 432, 433].includes(response.status) ? 'PROVIDER_RATE_LIMITED' : 'SEARCH_FAILED';
        this.logger.warn(`search_provider_failure provider=${provider} operation=search status=${response.status} code=${code}`);
        throw new SearchProviderError(code, response.status === 401 ? `${provider} rejected the API key.` : response.status === 403 ? `${provider} denied access; check account access.` : code === 'PROVIDER_RATE_LIMITED' ? `${provider} rate limit or quota reached.` : `${provider} search failed (HTTP ${response.status}).`);
      }
      const data = await response.json() as { web?: { results?: ProviderResult[] }; results?: ProviderResult[] };
      const results = (tavilyKey ? data.results ?? [] : data.web?.results ?? []).flatMap((item) => {
        if (!item.title || !item.url || !/^https?:\/\//i.test(item.url)) return [];
        return [{ title: item.title.slice(0, 300), url: item.url, description: (item.content ?? item.description ?? '').slice(0, 2000), age: item.published_date ?? item.page_age ?? null }];
      });
      if (!results.length) this.logger.warn(`search_provider_empty provider=${tavilyKey ? 'Tavily' : 'Brave'} operation=search`);
      return results;
    } catch (error) {
      if (error instanceof SearchProviderError) throw error;
      const timedOut = error instanceof DOMException && error.name === 'TimeoutError';
      this.logger.warn(`search_provider_failure provider=${tavilyKey ? 'Tavily' : 'Brave'} operation=search code=${timedOut ? 'PROVIDER_TIMEOUT' : 'NETWORK_UNAVAILABLE'}`);
      throw new SearchProviderError(timedOut ? 'PROVIDER_TIMEOUT' : 'NETWORK_UNAVAILABLE', timedOut ? 'Web search timed out.' : 'Could not reach the web search provider; check backend network access.');
    }
  }
}
