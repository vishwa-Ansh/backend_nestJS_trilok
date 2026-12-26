import { Injectable, UnauthorizedException } from '@nestjs/common';
import type { CanActivate, ExecutionContext } from '@nestjs/common';
import jwt from 'jsonwebtoken';
import type { Request } from 'express';

@Injectable()
export class OptionalAuthGuard implements CanActivate {
  canActivate(context: ExecutionContext) {
    const request = context.switchToHttp().getRequest<Request>();
    const token = request.cookies?.token;
    if (!token) return true;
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
