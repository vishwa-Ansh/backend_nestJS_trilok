import { describe, expect, it, vi } from 'vitest';
import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import jwt from 'jsonwebtoken';
import { DeveloperAccessGuard, DeveloperChatGuard } from './developer-access.guard.js';
import type { AuthService } from '../auth/auth.service.js';
import type { DeveloperBridgeService } from './developer-bridge.service.js';

function executionContext(request: Record<string, unknown>) {
  return { switchToHttp: () => ({ getRequest: () => request }) } as never;
}

describe('Developer API authorization', () => {
  it('rejects unauthenticated developer requests with 401', async () => {
    const guard = new DeveloperAccessGuard({ isDeveloperModeEnabled: vi.fn() } as unknown as AuthService, { resolveSessionToken: vi.fn() } as unknown as DeveloperBridgeService);
    await expect(guard.canActivate(executionContext({ headers: {}, cookies: {} }))).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('rejects disabled accounts and permits enabled accounts based on the database', async () => {
    vi.stubEnv('JWT_SECRET', 'developer-mode-test-secret-which-is-long-enough');
    const token = jwt.sign({ userId: '17' }, process.env.JWT_SECRET!, { algorithm: 'HS256' });
    const auth = { isDeveloperModeEnabled: vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true) } as unknown as AuthService;
    const guard = new DeveloperAccessGuard(auth, { resolveSessionToken: vi.fn() } as unknown as DeveloperBridgeService);
    const disabled = { headers: {}, cookies: { token } };
    await expect(guard.canActivate(executionContext(disabled))).rejects.toBeInstanceOf(ForbiddenException);
    const enabled = { headers: {}, cookies: { token } };
    await expect(guard.canActivate(executionContext(enabled))).resolves.toBe(true);
    expect(enabled).toHaveProperty('user.userId', 17);
    vi.unstubAllEnvs();
  });

  it('keeps normal Chat available while requiring Developer Mode for developer chat', async () => {
    const access = { canActivate: vi.fn().mockRejectedValue(new UnauthorizedException()) } as unknown as DeveloperAccessGuard;
    const guard = new DeveloperChatGuard(access);
    expect(guard.canActivate(executionContext({ body: { developerModeEnabled: false } }))).toBe(true);
    await expect(guard.canActivate(executionContext({ body: { developerModeEnabled: true } }))).rejects.toBeInstanceOf(UnauthorizedException);
    expect(access.canActivate).toHaveBeenCalledOnce();
  });
});
