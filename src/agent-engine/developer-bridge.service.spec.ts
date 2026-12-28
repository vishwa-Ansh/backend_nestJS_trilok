import { describe, expect, it, vi } from 'vitest';
import { BadRequestException } from '@nestjs/common';
import { DeveloperBridgeService } from './developer-bridge.service.js';
import type { PrismaService } from '../prisma/prisma.service.js';
import type { AuthService } from '../auth/auth.service.js';

function context(pages: Array<{ tabId: string; title: string; url: string; text: string }>, activeTabId: string, expiresAt = Date.now() + 60_000) {
  return JSON.stringify({ shareId: 'shared-tabs', activeTabId, pages, capturedAt: new Date().toISOString(), expiresAt });
}

function fixture(queryRows: unknown[] = [], affectedCount = 1) {
  const statements: Array<{ text: string; values: unknown[] }> = [];
  const raw = {
    sql: (parts: TemplateStringsArray, ...values: unknown[]) => {
      const statement = { text: parts.join('?'), values };
      statements.push(statement);
      return {
        returnsRow: () => ({ build: async () => queryRows }),
        affectedCount: () => ({ build: async () => affectedCount }),
      };
    },
  };
  const client = { raw, query: async (result: unknown) => result, execute: async (result: unknown) => result };
  const prisma = { client } as unknown as PrismaService;
  const service = new DeveloperBridgeService(prisma, {} as AuthService);
  return { service, statements };
}

describe('DeveloperBridgeService browser context', () => {
  it('returns the newest non-expired owned browser context when a newer session has stale context', async () => {
    const now = Date.now();
    const expired = context([{ tabId: 'old', title: 'Old', url: 'https://example.test/old', text: 'old' }], 'old', now - 1);
    const current = context([{ tabId: 'current', title: 'Current', url: 'https://example.test/current', text: 'current' }], 'current', now + 60_000);
    const { service, statements } = fixture([{ browserContext: expired }, { browserContext: current }]);
    const result = await service.getBrowserContext(41);
    expect(result).toMatchObject({ activeTabId: 'current', pages: [{ tabId: 'current' }] });
    expect(statements[0]?.values).toContain(41);
  });

  it('selects and removes only tabs in the owned live collection', async () => {
    const pages = [
      { tabId: 'a', title: 'A', url: 'https://example.test/a', text: 'A' },
      { tabId: 'b', title: 'B', url: 'https://example.test/b', text: 'B' },
    ];
    const { service, statements } = fixture([{ tokenHash: 'owned-session-hash', browserContext: context(pages, 'a') }]);
    const selected = await service.updateBrowserContext(41, 'b');
    expect(selected).toMatchObject({ activeTabId: 'b', pages });
    expect(statements[1]?.text).toContain('"userId" = ?');
    expect(statements[1]?.values).toContain(41);
    expect(statements[1]?.values).toContain('owned-session-hash');

    const removedFixture = fixture([{ tokenHash: 'owned-session-hash', browserContext: context(pages, 'a') }]);
    const removed = await removedFixture.service.updateBrowserContext(41, undefined, 'a');
    expect(removed).toMatchObject({ activeTabId: 'b', pages: [{ tabId: 'b' }] });
  });

  it('rejects stale or foreign tab identifiers without mutating the context', async () => {
    const { service, statements } = fixture([{ tokenHash: 'owned-session-hash', browserContext: context([{ tabId: 'a', title: 'A', url: 'https://example.test/a', text: 'A' }], 'a') }]);
    await expect(service.updateBrowserContext(41, 'another-user-tab')).rejects.toBeInstanceOf(BadRequestException);
    expect(statements).toHaveLength(1);
  });

  it('rejects a context that expired before the selection request', async () => {
    const { service, statements } = fixture([{ tokenHash: 'owned-session-hash', browserContext: context([{ tabId: 'a', title: 'A', url: 'https://example.test/a', text: 'A' }], 'a', Date.now() - 1) }]);
    await expect(service.updateBrowserContext(41, 'a')).rejects.toBeInstanceOf(BadRequestException);
    expect(statements).toHaveLength(1);
  });

  it('does not overwrite a context changed by a concurrent share or tab update', async () => {
    const { service } = fixture([{ tokenHash: 'owned-session-hash', browserContext: context([{ tabId: 'a', title: 'A', url: 'https://example.test/a', text: 'A' }], 'a') }], 0);
    await expect(service.updateBrowserContext(41, 'a')).rejects.toThrow('Shared browser tabs changed.');
  });
});
