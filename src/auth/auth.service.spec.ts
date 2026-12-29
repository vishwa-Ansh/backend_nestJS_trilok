import { describe, expect, it, vi } from 'vitest';
import { AuthService } from './auth.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { AuthController } from './auth.controller.js';

function createService(preferences = new Map<number, boolean>()) {
  const query = vi.fn(async (built: { text: string; values: unknown[] }) => {
    if (built.text.includes('FROM "DeveloperBridgeSession"')) return [{ userId: 19 }];
    if (built.text.includes('UPDATE "User"')) {
      const userId = Number(built.values[1]);
      preferences.set(userId, built.values[0] === true);
      return [{ id: userId, name: `User ${userId}`, email: `user${userId}@example.test`, avatar: null, emailVerified: false, developerModeEnabled: preferences.get(userId) }];
    }
    const userId = Number(built.values[0]);
    if (built.text.includes('SELECT "developerModeEnabled"')) return [{ developerModeEnabled: preferences.get(userId) ?? false }];
    return [{ id: userId, name: `User ${userId}`, email: `user${userId}@example.test`, avatar: null, emailVerified: false, developerModeEnabled: preferences.get(userId) ?? false }];
  });
  const raw = { sql: (strings: TemplateStringsArray, ...values: unknown[]) => ({
    returnsRow: () => ({ build: () => ({ text: strings.join('?'), values }) }),
    affectedCount: () => ({ build: () => ({ text: strings.join('?'), values }) }),
  }) };
  const prisma = { client: { raw, query } } as unknown as PrismaService;
  return { service: new AuthService(prisma), query, preferences };
}

describe('AuthService Developer Mode preference', () => {
  it('defaults to false for a user without an enabled preference', async () => {
    const { service } = createService();
    expect(await service.isDeveloperModeEnabled(1)).toBe(false);
    await expect(service.getCurrentUser(1)).resolves.toMatchObject({ developerModeEnabled: false });
  });

  it('enables and disables the authenticated account preference in PostgreSQL', async () => {
    const { service, preferences } = createService();
    await expect(service.setDeveloperModeEnabled(8, true)).resolves.toMatchObject({ id: '8', developerModeEnabled: true });
    await expect(service.setDeveloperModeEnabled(8, false)).resolves.toMatchObject({ id: '8', developerModeEnabled: false });
    expect(preferences.get(8)).toBe(false);
  });

  it('keeps preferences separate when the signed-in account changes', async () => {
    const { service } = createService(new Map([[1, true], [2, false]]));
    await expect(service.getCurrentUser(1)).resolves.toMatchObject({ developerModeEnabled: true });
    await expect(service.getCurrentUser(2)).resolves.toMatchObject({ developerModeEnabled: false });
  });

  it('accepts only an active browser pairing for an account with Developer Mode enabled', async () => {
    const { service, query } = createService(new Map([[19, true]]));
    await expect(service.resolveBrowserExtensionSession('paired-browser-token')).resolves.toBe(19);
    expect(query.mock.calls[0]?.[0].text).toContain('"clientType" =');
    await expect(service.resolveBrowserExtensionSession('')).resolves.toBeUndefined();
    await expect(createService(new Map([[19, false]])).service.resolveBrowserExtensionSession('paired-browser-token')).resolves.toBeUndefined();
  });

  it('updates only the account id established by authentication, ignoring ids in the payload', async () => {
    const setDeveloperModeEnabled = vi.fn().mockResolvedValue({ id: '42', developerModeEnabled: true });
    const controller = new AuthController({ setDeveloperModeEnabled } as unknown as AuthService);
    await controller.updateDeveloperMode({ user: { userId: 42 } } as never, { enabled: true } as never);
    expect(setDeveloperModeEnabled).toHaveBeenCalledWith(42, true);
  });
});
