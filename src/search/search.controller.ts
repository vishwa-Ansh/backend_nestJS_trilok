import { BadRequestException, Controller, Get, Query } from '@nestjs/common';
import { SearchService } from './search.service.js';

@Controller('search')
export class SearchController {
  constructor(private readonly searchService: SearchService) {}

  @Get()
  async search(@Query('q') rawQuery?: string) {
    const query = rawQuery?.trim();
    if (!query || query.length > 300) {
      throw new BadRequestException('Enter a search query of 1 to 300 characters.');
    }

    return { query, results: await this.searchService.search(query) };
  }
}
