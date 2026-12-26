import { ServiceUnavailableException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { HealthController } from './health.controller.js';
import type { PrismaService } from './prisma/prisma.service.js';

describe('HealthController', () => {
  it('keeps liveness independent from database readiness', () => {
    const controller = new HealthController({ checkConnection: vi.fn() } as unknown as PrismaService);
    expect(controller.liveness()).toEqual({ status: 'ok' });
  });

  it('reports the database as a readiness dependency', async () => {
    const controller = new HealthController({ checkConnection: vi.fn().mockResolvedValue(true) } as unknown as PrismaService);
    await expect(controller.readiness()).resolves.toEqual({ status: 'ready', dependencies: { database: 'ready' } });
  });

  it('returns unavailable while the database is unreachable', async () => {
    const controller = new HealthController({ checkConnection: vi.fn().mockResolvedValue(false) } as unknown as PrismaService);
    await expect(controller.readiness()).rejects.toBeInstanceOf(ServiceUnavailableException);
  });
});
