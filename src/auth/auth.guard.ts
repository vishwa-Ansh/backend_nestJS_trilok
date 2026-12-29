import {
    CanActivate,
    ExecutionContext,
    Injectable,
    UnauthorizedException,
} from '@nestjs/common';
import jwt from 'jsonwebtoken';
import type { Request } from 'express';
import { AuthService } from './auth.service.js';

@Injectable()
export class AuthGuard
    implements CanActivate {
    constructor(private readonly authService: AuthService) {}

    async canActivate(
        context: ExecutionContext,
    ): Promise<boolean> {
        const request =
            context.switchToHttp().getRequest<Request>();

        const token = request.cookies?.token;

        if (!token) {
            const bearer = request.headers.authorization?.startsWith('Bearer ')
                ? request.headers.authorization.slice(7).trim()
                : '';
            const userId = await this.authService.resolveBrowserExtensionSession(bearer);
            if (!userId) throw new UnauthorizedException('Not authenticated');
            request.user = { userId };
            return true;
        }

        const secret = process.env.JWT_SECRET;

        if (!secret) {
            throw new UnauthorizedException(
                'Authentication service is not configured',
            );
        }

        try {
            const decoded = jwt.verify(token, secret, { algorithms: ['HS256'] });

            if (
                !decoded ||
                typeof decoded !== 'object' ||
                !decoded.userId
            ) {
                throw new UnauthorizedException(
                    'Invalid session',
                );
            }

            const userId = Number(decoded.userId);
            if (!Number.isSafeInteger(userId) || userId < 1) throw new UnauthorizedException('Invalid session');
            request.user = { userId };

            return true;
        } catch {
            throw new UnauthorizedException(
                'Invalid or expired session',
            );
        }
    }
}
