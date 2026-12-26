import { Controller, Get, ServiceUnavailableException } from '@nestjs/common';
import { PrismaService } from './prisma/prisma.service.js';

@Controller('health')
export class HealthController {
  constructor(private readonly prisma: PrismaService) {}

  @Get('live')
  liveness() {
    return { status: 'ok' };
  }

  @Get('ready')
  async readiness() {
    if (!await this.prisma.checkConnection()) {
      throw new ServiceUnavailableException('Database is not ready.');
    }
    return { status: 'ready', dependencies: { database: 'ready' } };
  }
}
