import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import jwt from 'jsonwebtoken';
import { randomUUID } from 'node:crypto';
import type { Request, Response } from 'express';

const cookieOptions = () => ({
  httpOnly: true,
  secure: process.env.NODE_ENV === 'production',
  sameSite: process.env.NODE_ENV === 'production' ? 'none' as const : 'lax' as const,
  path: '/',
  maxAge: 30 * 24 * 60 * 60 * 1000,
});

@Injectable()
export class ConversationIdentityService {
  resolve(request: Request, response: Response) {
    const secret = process.env.JWT_SECRET;
    if (!secret) throw new ServiceUnavailableException('Conversation identity is not configured.');
    const accountToken = request.cookies?.token;
    if (accountToken) {
      try {
        const claims = jwt.verify(accountToken, secret, { algorithms: ['HS256'] });
        if (claims && typeof claims === 'object' && 'userId' in claims) {
          const userId = Number(claims.userId);
          if (Number.isSafeInteger(userId) && userId > 0) return { type: 'user' as const, userId };
        }
      } catch { /* An expired account cookie is cleared and isolated into a guest session. */ }
      response.clearCookie('token', { httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: process.env.NODE_ENV === 'production' ? 'none' : 'lax', path: '/' });
    }

    const guestToken = request.cookies?.guest_session;
    if (guestToken) {
      try {
        const claims = jwt.verify(guestToken, secret, { algorithms: ['HS256'] });
        if (claims && typeof claims === 'object' && claims.kind === 'guest' && typeof claims.guestId === 'string' && /^[0-9a-f-]{36}$/i.test(claims.guestId)) {
          return { type: 'guest' as const, guestId: claims.guestId };
        }
      } catch { /* Issue a new isolated guest identity below. */ }
    }

    const guestId = randomUUID();
    const token = jwt.sign({ kind: 'guest', guestId }, secret, { algorithm: 'HS256', expiresIn: '30d' });
    response.cookie('guest_session', token, cookieOptions());
    return { type: 'guest' as const, guestId };
  }
}
