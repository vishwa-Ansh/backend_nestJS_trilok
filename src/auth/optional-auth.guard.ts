import { Injectable, UnauthorizedException } from '@nestjs/common';
import type { CanActivate, ExecutionContext } from '@nestjs/common';
import jwt from 'jsonwebtoken';
import type { Request } from 'express';
import { AuthService } from './auth.service.js';

@Injectable()
export class OptionalAuthGuard implements CanActivate {
  constructor(private readonly authService: AuthService) {}

  async canActivate(context: ExecutionContext) {
    const request = context.switchToHttp().getRequest<Request>();
    const token = request.cookies?.token;
    if (!token) {
      const bearer = request.headers.authorization?.startsWith('Bearer ')
        ? request.headers.authorization.slice(7).trim()
        : '';
      if (!bearer) return true;
      const browserUserId = await this.authService.resolveBrowserExtensionSession(bearer);
      if (browserUserId) {
        request.user = { userId: browserUserId };
        return true;
      }
      // Allow paired VS Code bridge sessions on Developer Mode chat requests
      if (request.body?.developerModeEnabled === true) {
        const vscodeUserId = await this.authService.resolveVsCodeBridgeSession(bearer);
        if (vscodeUserId) {
          request.user = { userId: vscodeUserId };
          return true;
        }
        throw new UnauthorizedException('VS Code bridge session expired or was revoked. Reconnect from Ugronith Settings → Developer Mode.');
      }
      throw new UnauthorizedException('Invalid or expired extension session. Connect this browser again.');
    }
    const secret = process.env.JWT_SECRET;
    if (!secret) throw new UnauthorizedException('Authentication service is not configured.');
    try {
      const decoded = jwt.verify(token, secret, { algorithms: ['HS256'] });
      if (!decoded || typeof decoded !== 'object' || !('userId' in decoded)) throw new Error('Invalid account session');
      const userId = Number(decoded.userId);
      if (!Number.isSafeInteger(userId) || userId < 1) throw new Error('Invalid account session');
      request.user = { userId };
      return true;
    } catch {
      throw new UnauthorizedException('Invalid or expired session. Sign in again.');
    }
  }
}
