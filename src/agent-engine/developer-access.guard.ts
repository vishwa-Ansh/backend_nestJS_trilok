import { CanActivate, ExecutionContext, ForbiddenException, Injectable, UnauthorizedException } from '@nestjs/common';
import jwt from 'jsonwebtoken';
import type { Request } from 'express';
import { AuthService } from '../auth/auth.service.js';
import { DeveloperBridgeService } from './developer-bridge.service.js';

@Injectable()
export class DeveloperAccessGuard implements CanActivate {
  constructor(private readonly auth: AuthService, private readonly bridge: DeveloperBridgeService) {}

  async canActivate(context: ExecutionContext) {
    const request = context.switchToHttp().getRequest<Request>();
    const cookieToken = request.cookies?.token;
    const authorization = request.headers.authorization;
    let userId: number | undefined;

    if (cookieToken) {
      const secret = process.env.JWT_SECRET;
      if (!secret) throw new UnauthorizedException('Authentication service is not configured.');
      try {
        const decoded = jwt.verify(cookieToken, secret, { algorithms: ['HS256'] });
        if (!decoded || typeof decoded !== 'object' || 'tokenType' in decoded) throw new Error('Invalid account session.');
        const value = Number(decoded.userId);
        if (Number.isSafeInteger(value) && value > 0) userId = value;
      } catch { throw new UnauthorizedException('Invalid or expired session. Sign in again.'); }
    } else if (authorization?.startsWith('Bearer ')) {
      userId = await this.bridge.resolveSessionToken(authorization.slice(7).trim());
      if (!userId) throw new UnauthorizedException('VS Code connection expired or was revoked. Connect again from Ugronith.');
    }

    if (!userId) throw new UnauthorizedException('Sign in and enable Developer Mode to use this API.');
    request.user = { userId };
    if (!await this.auth.isDeveloperModeEnabled(userId)) throw new ForbiddenException('Developer Mode is disabled for this account.');
    return true;
  }
}

@Injectable()
export class DeveloperModeGuard implements CanActivate {
  constructor(private readonly auth: AuthService) {}

  async canActivate(context: ExecutionContext) {
    const request = context.switchToHttp().getRequest<Request>();
    if (!request.user?.userId) throw new UnauthorizedException('Sign in to enable Developer Mode.');
    if (!await this.auth.isDeveloperModeEnabled(request.user.userId)) throw new ForbiddenException('Enable Developer Mode in Settings first.');
    return true;
  }
}

@Injectable()
export class DeveloperChatGuard implements CanActivate {
  constructor(private readonly access: DeveloperAccessGuard) {}

  canActivate(context: ExecutionContext) {
    const request = context.switchToHttp().getRequest<Request>();
    if (request.body?.developerModeEnabled !== true) return true;
    return this.access.canActivate(context);
  }
}
