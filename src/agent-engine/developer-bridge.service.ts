import { BadRequestException, ForbiddenException, Injectable, UnauthorizedException } from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import { AuthService } from '../auth/auth.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { publicBrowserContext, readStoredBrowserContext, type BrowserContextPage } from './browser-context.contract.js';

const bridgeSessionRow = { userId: { codecId: 'pg/int4@1', nullable: false } } as const;

@Injectable()
export class DeveloperBridgeService {
  private readonly pairings = new Map<string, { userId: number; expiresAt: number }>();

  constructor(private readonly prisma: PrismaService, private readonly auth: AuthService) {}

  async startBrowserPairing(pollSecret: string, pkceChallenge: string, redirectUri: string) {
    const id = randomBytes(24).toString('base64url');
    const expiresAt = new Date(Date.now() + 5 * 60_000);
    await this.prisma.client.execute(this.prisma.client.raw.sql`
      DELETE FROM "BrowserPairingRequest" WHERE "expiresAt" < now() - interval '1 day'
    `.affectedCount().build());
    await this.prisma.client.execute(this.prisma.client.raw.sql`
      INSERT INTO "BrowserPairingRequest" ("id", "pollSecretHash", "pkceChallenge", "redirectUri", "expiresAt")
      VALUES (${id}, ${this.hash(pollSecret)}, ${pkceChallenge}, ${redirectUri}, ${expiresAt.toISOString()}::timestamptz)
    `.affectedCount().build());
    return { requestId: id, expiresAt: expiresAt.toISOString() };
  }

  async approveBrowserPairing(requestId: string, userId: number) {
    if (!await this.auth.isDeveloperModeEnabled(userId)) throw new ForbiddenException('Enable Developer Mode before connecting browser tools.');
    const code = randomBytes(32).toString('base64url');
    const rows = await this.prisma.client.query(this.prisma.client.raw.sql`
      UPDATE "BrowserPairingRequest" SET "userId" = ${userId}, "authorizationCodeHash" = ${this.hash(code)}
      WHERE "id" = ${requestId} AND "expiresAt" > now() AND "consumedAt" IS NULL AND "userId" IS NULL
      RETURNING "redirectUri"
    `.returnsRow({ redirectUri: { codecId: 'pg/text@1', nullable: false } }).build());
    if (!rows.length) throw new UnauthorizedException('This browser pairing request expired or was already approved.');
    return { code, redirectUri: rows[0].redirectUri };
  }

  async browserPairingStatus(requestId: string, pollSecret: string) {
    const rows = await this.prisma.client.query(this.prisma.client.raw.sql`
      SELECT "userId", "expiresAt"::text AS "expiresAt"
      FROM "BrowserPairingRequest" WHERE "id" = ${requestId} AND "pollSecretHash" = ${this.hash(pollSecret)}
        AND "expiresAt" > now() AND "consumedAt" IS NULL LIMIT 1
    `.returnsRow({ userId: { codecId: 'pg/int4@1', nullable: true }, expiresAt: { codecId: 'pg/text@1', nullable: false } }).build());
    if (!rows.length) return { status: 'expired' as const };
    return { status: rows[0].userId ? 'approved' as const : 'pending' as const, expiresAt: rows[0].expiresAt };
  }

  async exchangeBrowserPairing(requestId: string, pollSecret: string, code: string, verifier: string) {
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    const rows = await this.prisma.client.query(this.prisma.client.raw.sql`
      UPDATE "BrowserPairingRequest" SET "consumedAt" = now()
      WHERE "id" = ${requestId} AND "pollSecretHash" = ${this.hash(pollSecret)}
        AND "authorizationCodeHash" = ${this.hash(code)} AND "pkceChallenge" = ${challenge}
        AND "expiresAt" > now() AND "consumedAt" IS NULL AND "userId" IS NOT NULL
      RETURNING "userId"
    `.returnsRow({ userId: { codecId: 'pg/int4@1', nullable: false } }).build());
    const userId = rows[0]?.userId;
    if (!userId || !await this.auth.isDeveloperModeEnabled(userId)) throw new UnauthorizedException('Pairing code is invalid, expired, or already used.');
    const session = await this.createSession(userId, 'browser');
    const user = await this.auth.getCurrentUser(userId);
    if (!user) throw new UnauthorizedException('The Ugronith account is no longer available.');
    return { ...session, user: { id: user.id, email: user.email, name: user.name, avatar: user.avatar } };
  }

  createPairing(userId: number) {
    const pairingToken = randomBytes(32).toString('base64url');
    const expiresAt = Date.now() + 120_000;
    this.pairings.set(this.hash(pairingToken), { userId, expiresAt });
    for (const [key, pairing] of this.pairings) if (pairing.expiresAt <= Date.now()) this.pairings.delete(key);
    return { pairingToken, expiresAt: new Date(expiresAt).toISOString() };
  }

  async exchangePairing(pairingToken: string) {
    const key = this.hash(pairingToken);
    const pairing = this.pairings.get(key);
    this.pairings.delete(key);
    if (!pairing || pairing.expiresAt <= Date.now() || !await this.auth.isDeveloperModeEnabled(pairing.userId)) {
      throw new UnauthorizedException('This VS Code pairing request expired. Start a new connection from Ugronith.');
    }
    return this.createSession(pairing.userId);
  }

  async revokeSession(token: string, userId: number) {
    if (!token || token.length > 128) return false;
    await this.prisma.client.execute(this.prisma.client.raw.sql`
      UPDATE "DeveloperBridgeSession" SET "revokedAt" = now(), "browserContext" = NULL
      WHERE "tokenHash" = ${this.hash(token)} AND "userId" = ${userId} AND "revokedAt" IS NULL
    `.affectedCount().build());
    return true;
  }

  async revokeAllForUser(userId: number) {
    await this.prisma.client.execute(this.prisma.client.raw.sql`
      UPDATE "DeveloperBridgeSession" SET "revokedAt" = now(), "browserContext" = NULL
      WHERE "userId" = ${userId} AND "revokedAt" IS NULL
    `.affectedCount().build());
  }

  async revokeBrowserSessionsForUser(userId: number) {
    await this.prisma.client.execute(this.prisma.client.raw.sql`
      UPDATE "DeveloperBridgeSession" SET "revokedAt" = now(), "browserContext" = NULL
      WHERE "userId" = ${userId} AND "clientType" = 'browser' AND "revokedAt" IS NULL
    `.affectedCount().build());
    return { disconnected: true };
  }

  async browserStatus(userId: number) {
    const activeRows = await this.prisma.client.query(this.prisma.client.raw.sql`
      SELECT "createdAt"::text AS "createdAt", "expiresAt"::text AS "expiresAt", "lastSeenAt"::text AS "lastSeenAt"
      FROM "DeveloperBridgeSession"
      WHERE "userId" = ${userId} AND "clientType" = 'browser' AND "revokedAt" IS NULL AND "expiresAt" > now()
        AND "lastSeenAt" > now() - interval '5 minutes'
      ORDER BY "createdAt" DESC LIMIT 20
    `.returnsRow({
      createdAt: { codecId: 'pg/text@1', nullable: false },
      expiresAt: { codecId: 'pg/text@1', nullable: false },
      lastSeenAt: { codecId: 'pg/text@1', nullable: true },
    }).build());
    if (activeRows.length > 0) {
      return {
        connected: true,
        hasValidSession: true,
        stale: false,
        lastActiveAt: activeRows[0].lastSeenAt,
        connections: activeRows.map((row) => ({ connectedAt: row.createdAt, expiresAt: row.expiresAt, lastActiveAt: row.lastSeenAt })),
      };
    }
    const validRows = await this.prisma.client.query(this.prisma.client.raw.sql`
      SELECT "lastSeenAt"::text AS "lastSeenAt", "expiresAt"::text AS "expiresAt"
      FROM "DeveloperBridgeSession"
      WHERE "userId" = ${userId} AND "clientType" = 'browser' AND "revokedAt" IS NULL AND "expiresAt" > now()
      ORDER BY "lastSeenAt" DESC NULLS LAST LIMIT 1
    `.returnsRow({
      lastSeenAt: { codecId: 'pg/text@1', nullable: true },
      expiresAt: { codecId: 'pg/text@1', nullable: false },
    }).build());
    return {
      connected: false,
      hasValidSession: validRows.length > 0,
      stale: validRows.length > 0,
      lastActiveAt: validRows[0]?.lastSeenAt ?? null,
      connections: [],
    };
  }

  async heartbeat(token: string, userId: number) {
    const sessionRows = await this.prisma.client.query(this.prisma.client.raw.sql`
      SELECT "expiresAt" FROM "DeveloperBridgeSession"
      WHERE "tokenHash" = ${this.hash(token)} AND "userId" = ${userId} AND "clientType" = 'browser'
        AND "revokedAt" IS NULL AND "expiresAt" > now() LIMIT 1
    `.returnsRow({ expiresAt: { codecId: 'pg/timestamptz-string@1', nullable: false } }).build());
    if (!sessionRows.length) throw new UnauthorizedException('Browser session is no longer active.');
    const rotate = new Date(sessionRows[0].expiresAt).getTime() <= Date.now() + 7 * 24 * 60 * 60_000;
    const nextToken = rotate ? randomBytes(32).toString('base64url') : undefined;
    const rows = await this.prisma.client.query(this.prisma.client.raw.sql`
      UPDATE "DeveloperBridgeSession" SET "lastSeenAt" = now(),
        "tokenHash" = CASE WHEN ${Boolean(nextToken)} THEN ${nextToken ? this.hash(nextToken) : ''} ELSE "tokenHash" END,
        "expiresAt" = CASE WHEN ${Boolean(nextToken)} THEN now() + interval '30 days' ELSE "expiresAt" END
      WHERE "tokenHash" = ${this.hash(token)} AND "userId" = ${userId} AND "clientType" = 'browser'
        AND "revokedAt" IS NULL AND "expiresAt" > now() RETURNING "userId", "expiresAt"::text AS "expiresAt"
    `.returnsRow({ userId: { codecId: 'pg/int4@1', nullable: false }, expiresAt: { codecId: 'pg/text@1', nullable: false } }).build());
    if (!rows.length) throw new UnauthorizedException('Browser session is no longer active.');
    return { connected: true, expiresAt: rows[0].expiresAt, ...(nextToken ? { token: nextToken } : {}) };
  }

  async storeBrowserContext(token: string, userId: number, pages: BrowserContextPage[], shareId?: string, activeTabId?: string) {
    if (!token || token.length > 128) throw new UnauthorizedException('Browser session is invalid. Sign in again from the extension.');
    const normalizedPages: Array<Record<string, unknown>> = pages.slice(0, 8).map((page) => ({ ...page, text: typeof page.text === 'string' ? page.text.slice(0, 9000) : '' }));
    const uniquePages = [...new Map<string, Record<string, unknown>>(normalizedPages.map((page) => [String(page.tabId), page])).values()];
    const resolvedActiveTabId = uniquePages.some((page) => String(page.tabId) === activeTabId) ? activeTabId : String(uniquePages[0]?.tabId ?? '');
    const resolvedShareId = shareId ?? randomBytes(18).toString('base64url');
    const context = JSON.stringify({ shareId: resolvedShareId, activeTabId: resolvedActiveTabId, pages: uniquePages, capturedAt: new Date().toISOString(), expiresAt: Date.now() + 15 * 60_000 });
    if (context.length > 100_000) throw new ForbiddenException('Selected browser pages exceed the context size limit. Share fewer pages.');
    const rows = await this.prisma.client.query(this.prisma.client.raw.sql`
      UPDATE "DeveloperBridgeSession" SET "browserContext" = ${context}
      WHERE "tokenHash" = ${this.hash(token)} AND "userId" = ${userId} AND "clientType" = 'browser'
        AND "revokedAt" IS NULL AND "expiresAt" > now()
      RETURNING "userId"
    `.returnsRow({ userId: { codecId: 'pg/int4@1', nullable: false } }).build());
    if (!rows.length) throw new UnauthorizedException('Browser session is no longer active. Sign in again from the extension.');
    return { stored: true, shareId: resolvedShareId, activeTabId: resolvedActiveTabId, pageCount: uniquePages.length };
  }

  async getBrowserContext(userId: number) {
    const rows = await this.prisma.client.query(this.prisma.client.raw.sql`
      SELECT "browserContext" FROM "DeveloperBridgeSession"
      WHERE "userId" = ${userId} AND "clientType" = 'browser' AND "revokedAt" IS NULL AND "expiresAt" > now()
        AND "browserContext" IS NOT NULL
      ORDER BY "createdAt" DESC LIMIT 20
    `.returnsRow({ browserContext: { codecId: 'pg/text@1', nullable: true } }).build());
    for (const row of rows) {
      const context = readStoredBrowserContext(row.browserContext);
      if (context) return publicBrowserContext(context);
    }
    return { pages: [], activeTabId: '', capturedAt: null };
  }

  async clearBrowserContext(userId: number) {
    await this.prisma.client.execute(this.prisma.client.raw.sql`
      UPDATE "DeveloperBridgeSession" SET "browserContext" = NULL
      WHERE "userId" = ${userId} AND "clientType" = 'browser' AND "revokedAt" IS NULL AND "expiresAt" > now()
    `.affectedCount().build());
    return { cleared: true };
  }

  async updateBrowserContext(userId: number, activeTabId?: string, removeTabId?: string) {
    const rows = await this.prisma.client.query(this.prisma.client.raw.sql`
      SELECT "tokenHash", "browserContext" FROM "DeveloperBridgeSession"
      WHERE "userId" = ${userId} AND "clientType" = 'browser' AND "revokedAt" IS NULL AND "expiresAt" > now()
        AND "browserContext" IS NOT NULL
      ORDER BY "createdAt" DESC LIMIT 20
    `.returnsRow({ tokenHash: { codecId: 'pg/text@1', nullable: false }, browserContext: { codecId: 'pg/text@1', nullable: true } }).build());
    const row = rows.find((candidate) => readStoredBrowserContext(candidate.browserContext));
    const value = row ? readStoredBrowserContext(row.browserContext) : undefined;
    if (!row || typeof row.browserContext !== 'string' || !value) throw new BadRequestException('No current shared browser tabs are available. Share them again.');
    const originalContext = row.browserContext;
    let pages = [...value.pages];
    if (removeTabId) {
      if (!pages.some((page) => page.tabId === removeTabId)) throw new BadRequestException('That tab is not in the shared collection.');
      pages = pages.filter((page) => page.tabId !== removeTabId);
    }
    let nextActive = activeTabId ?? value.activeTabId;
    if (removeTabId && nextActive === removeTabId) nextActive = String(pages[0]?.tabId ?? '');
    if (nextActive && !pages.some((page) => page.tabId === nextActive)) throw new BadRequestException('The active tab is not in the shared collection.');
    if (pages.length) {
      const nextContext = JSON.stringify({ ...value, pages, activeTabId: nextActive ?? pages[0]!.tabId });
      const result = await this.prisma.client.execute(this.prisma.client.raw.sql`
        UPDATE "DeveloperBridgeSession" SET "browserContext" = ${nextContext}
        WHERE "tokenHash" = ${row.tokenHash} AND "browserContext" = ${originalContext}
          AND "userId" = ${userId} AND "clientType" = 'browser' AND "revokedAt" IS NULL AND "expiresAt" > now()
      `.affectedCount().build());
      if (!result) throw new BadRequestException('Shared browser tabs changed. Refresh the tab collection and try again.');
    } else {
      const result = await this.prisma.client.execute(this.prisma.client.raw.sql`
        UPDATE "DeveloperBridgeSession" SET "browserContext" = NULL
        WHERE "tokenHash" = ${row.tokenHash} AND "browserContext" = ${originalContext}
          AND "userId" = ${userId} AND "clientType" = 'browser' AND "revokedAt" IS NULL AND "expiresAt" > now()
      `.affectedCount().build());
      if (!result) throw new BadRequestException('Shared browser tabs changed. Refresh the tab collection and try again.');
    }
    return { updated: true, ...publicBrowserContext({ ...value, activeTabId: nextActive ?? '', pages }) };
  }

  private async createSession(userId: number, clientType = 'vscode') {
    const token = randomBytes(32).toString('base64url');
    const expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
    await this.prisma.client.query(this.prisma.client.raw.sql`
      INSERT INTO "DeveloperBridgeSession" ("tokenHash", "userId", "expiresAt", "clientType")
      VALUES (${this.hash(token)}, ${userId}, ${expiresAt.toISOString()}::timestamptz, ${clientType})
    `.affectedCount().build());
    return { token, expiresAt: expiresAt.toISOString() };
  }

  async resolveSessionToken(token: string) {
    if (!token || token.length > 128) return undefined;
    const rows = await this.prisma.client.query(this.prisma.client.raw.sql`
      SELECT "userId" FROM "DeveloperBridgeSession"
      WHERE "tokenHash" = ${this.hash(token)} AND "revokedAt" IS NULL AND "expiresAt" > now()
      LIMIT 1
    `.returnsRow(bridgeSessionRow).build());
    const userId = rows[0]?.userId;
    if (!userId || !await this.auth.isDeveloperModeEnabled(userId)) return undefined;
    return userId;
  }

  async browserSessionFingerprint(token: string, userId: number) {
    if (!token || token.length > 128) throw new UnauthorizedException('A connected browser extension session is required.');
    const rows = await this.prisma.client.query(this.prisma.client.raw.sql`
      SELECT "tokenHash" FROM "DeveloperBridgeSession"
      WHERE "tokenHash" = ${this.hash(token)} AND "userId" = ${userId} AND "clientType" = 'browser'
        AND "revokedAt" IS NULL AND "expiresAt" > now() LIMIT 1
    `.returnsRow({ tokenHash: { codecId: 'pg/text@1', nullable: false } }).build());
    if (!rows.length) throw new UnauthorizedException('A connected browser extension session is required.');
    return rows[0].tokenHash;
  }

  private hash(value: string) { return createHash('sha256').update(value).digest('hex'); }
}
