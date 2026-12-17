import { BadGatewayException, BadRequestException, Controller, Get, Query, ServiceUnavailableException } from '@nestjs/common';

type SearchProviderResult = {
  title?: string;
  url?: string;
  description?: string;
  content?: string;
  page_age?: string;
  published_date?: string;
};

@Controller('search')
export class SearchController {
  @Get()
  async search(@Query('q') rawQuery?: string) {
    const query = rawQuery?.trim();
    if (!query || query.length > 300) {
      throw new BadRequestException('Enter a search query of 1 to 300 characters.');
    }

    const configured = process.env.BRAVE_SEARCH_API_KEY?.trim() ?? '';
    const tavilyKey = process.env.TAVILY_API_KEY?.trim() || (configured.startsWith('tvly-') ? configured : '');
    const braveKey = tavilyKey ? '' : configured;
    if (!tavilyKey && !braveKey) {
      throw new ServiceUnavailableException('Web search is not configured on the API server. Set TAVILY_API_KEY or BRAVE_SEARCH_API_KEY.');
    }

    try {
      let response: Response;
      if (tavilyKey) {
        response = await fetch('https://api.tavily.com/search', {
          method: 'POST',
          headers: { Accept: 'application/json', 'Content-Type': 'application/json', Authorization: `Bearer ${tavilyKey}` },
          body: JSON.stringify({ query, search_depth: 'basic', max_results: 8, include_answer: false }),
          signal: AbortSignal.timeout(15_000),
        });
      } else {
        const url = new URL('https://api.search.brave.com/res/v1/web/search');
        url.searchParams.set('q', query);
        url.searchParams.set('count', '8');
        url.searchParams.set('safesearch', 'moderate');
        url.searchParams.set('text_decorations', 'false');
        response = await fetch(url, { headers: { Accept: 'application/json', 'X-Subscription-Token': braveKey }, signal: AbortSignal.timeout(15_000) });
      }
      if (!response.ok) throw new BadGatewayException(`Search provider returned HTTP ${response.status}.`);

      const data = await response.json() as { web?: { results?: SearchProviderResult[] }; results?: SearchProviderResult[] };
      const results = (tavilyKey ? data.results ?? [] : data.web?.results ?? []).flatMap((item) => {
        if (!item.title || !item.url || !/^https?:\/\//i.test(item.url)) return [];
        return [{ title: item.title, url: item.url, description: item.content ?? item.description ?? '', age: item.published_date ?? item.page_age ?? null }];
      });
      return { query, results };
    } catch (error) {
      if (error instanceof BadGatewayException || error instanceof BadRequestException || error instanceof ServiceUnavailableException) throw error;
      throw new BadGatewayException('Could not reach the web search provider.');
    }
  }
}
