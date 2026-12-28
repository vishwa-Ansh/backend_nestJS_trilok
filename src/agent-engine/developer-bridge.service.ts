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
    return this.createSession(userId);
  }

  async revokeSession(token: string, userId: number) {
    if (!token || token.length > 128) return false;
    await this.prisma.client.execute(this.prisma.client.raw.sql`
      UPDATE "DeveloperBridgeSession" SET "revokedAt" = now()
      WHERE "tokenHash" = ${this.hash(token)} AND "userId" = ${userId} AND "revokedAt" IS NULL
    `.affectedCount().build());
    return true;
  }

  async revokeAllForUser(userId: number) {
    await this.prisma.client.execute(this.prisma.client.raw.sql`
      UPDATE "DeveloperBridgeSession" SET "revokedAt" = now()
      WHERE "userId" = ${userId} AND "revokedAt" IS NULL
    `.affectedCount().build());
  }

  async browserStatus(userId: number) {
    const rows = await this.prisma.client.query(this.prisma.client.raw.sql`
      SELECT "createdAt", "expiresAt", "revokedAt"
      FROM "DeveloperBridgeSession"
      WHERE "userId" = ${userId} AND "revokedAt" IS NULL AND "expiresAt" > now()
      ORDER BY "createdAt" DESC LIMIT 20
    `.returnsRow({
      createdAt: { codecId: 'pg/timestamptz@1', nullable: false },
      expiresAt: { codecId: 'pg/timestamptz@1', nullable: false },
      revokedAt: { codecId: 'pg/timestamptz@1', nullable: true },
    }).build());
    return { connected: rows.length > 0, connections: rows.map((row) => ({ connectedAt: row.createdAt, expiresAt: row.expiresAt })) };
  }

  private async createSession(userId: number) {
    const token = randomBytes(32).toString('base64url');
    const expiresAt = new Date(Date.now() + 100 * 365 * 24 * 60 * 60 * 1000);
    await this.prisma.client.query(this.prisma.client.raw.sql`
      INSERT INTO "DeveloperBridgeSession" ("tokenHash", "userId", "expiresAt")
      VALUES (${this.hash(token)}, ${userId}, ${expiresAt.toISOString()}::timestamptz)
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
