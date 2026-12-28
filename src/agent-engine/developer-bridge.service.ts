import { ForbiddenException, Injectable, UnauthorizedException } from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import { AuthService } from '../auth/auth.service.js';
import { PrismaService } from '../prisma/prisma.service.js';

const bridgeSessionRow = { userId: { codecId: 'pg/int4@1', nullable: false } } as const;

@Injectable()
export class DeveloperBridgeService {
  private readonly pairings = new Map<string, { userId: number; expiresAt: number }>();

  constructor(private readonly prisma: PrismaService, private readonly auth: AuthService) {}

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

  async createExtensionSession(email: string, password: string) {
    const result = await this.auth.login(email, password);
    if (!result.user) throw new UnauthorizedException('Invalid email or password.');
    const userId = Number(result.user.id);
    if (!result.user.developerModeEnabled) throw new ForbiddenException('Enable Developer Mode in Ugronith before connecting browser tools.');
    return this.createSession(userId, 'browser');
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

  async browserStatus(userId: number) {
    const rows = await this.prisma.client.query(this.prisma.client.raw.sql`
      SELECT "createdAt"::text AS "createdAt", "expiresAt"::text AS "expiresAt"
      FROM "DeveloperBridgeSession"
      WHERE "userId" = ${userId} AND "clientType" = 'browser' AND "revokedAt" IS NULL AND "expiresAt" > now()
      ORDER BY "createdAt" DESC LIMIT 20
    `.returnsRow({
      createdAt: { codecId: 'pg/text@1', nullable: false },
      expiresAt: { codecId: 'pg/text@1', nullable: false },
    }).build());
    return { connected: rows.length > 0, connections: rows.map((row) => ({ connectedAt: row.createdAt, expiresAt: row.expiresAt })) };
  }

  async storeBrowserContext(token: string, userId: number, pages: Array<Record<string, unknown>>) {
    if (!token || token.length > 128) throw new UnauthorizedException('Browser session is invalid. Sign in again from the extension.');
    const context = JSON.stringify({ pages: pages.slice(0, 8), expiresAt: Date.now() + 15 * 60_000 });
    if (context.length > 100_000) throw new ForbiddenException('Selected browser pages exceed the context size limit. Share fewer pages.');
    const rows = await this.prisma.client.query(this.prisma.client.raw.sql`
      UPDATE "DeveloperBridgeSession" SET "browserContext" = ${context}
      WHERE "tokenHash" = ${this.hash(token)} AND "userId" = ${userId} AND "clientType" = 'browser'
        AND "revokedAt" IS NULL AND "expiresAt" > now()
      RETURNING "userId"
    `.returnsRow({ userId: { codecId: 'pg/int4@1', nullable: false } }).build());
    if (!rows.length) throw new UnauthorizedException('Browser session is no longer active. Sign in again from the extension.');
    return { stored: true, pageCount: pages.length };
  }

  async getBrowserContext(userId: number) {
    const rows = await this.prisma.client.query(this.prisma.client.raw.sql`
      SELECT "browserContext" FROM "DeveloperBridgeSession"
      WHERE "userId" = ${userId} AND "clientType" = 'browser' AND "revokedAt" IS NULL AND "expiresAt" > now()
      ORDER BY "createdAt" DESC LIMIT 1
    `.returnsRow({ browserContext: { codecId: 'pg/text@1', nullable: true } }).build());
    const raw = rows[0]?.browserContext;
    if (typeof raw !== 'string') return { pages: [], capturedAt: null };
    try {
      const context = JSON.parse(raw) as { pages?: unknown; expiresAt?: unknown };
      if (!Array.isArray(context.pages) || typeof context.expiresAt !== 'number' || context.expiresAt <= Date.now()) return { pages: [], capturedAt: null };
      return { pages: context.pages.slice(0, 8), capturedAt: new Date(context.expiresAt - 15 * 60_000).toISOString() };
    } catch { return { pages: [], capturedAt: null }; }
  }

  async clearBrowserContext(userId: number) {
    await this.prisma.client.execute(this.prisma.client.raw.sql`
      UPDATE "DeveloperBridgeSession" SET "browserContext" = NULL
      WHERE "userId" = ${userId} AND "clientType" = 'browser' AND "revokedAt" IS NULL AND "expiresAt" > now()
    `.affectedCount().build());
    return { cleared: true };
  }

  private async createSession(userId: number, clientType = 'vscode') {
    const token = randomBytes(32).toString('base64url');
    const expiresAt = new Date(Date.now() + 100 * 365 * 24 * 60 * 60 * 1000);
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

  private hash(value: string) { return createHash('sha256').update(value).digest('hex'); }
}
