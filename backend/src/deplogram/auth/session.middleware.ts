import { Injectable, NestMiddleware } from '@nestjs/common';
import { Request, Response, NextFunction } from 'express';

import { DatabaseService } from '../database/database.service.js';
import type { Viewer } from '../types.js';

const SESSION_COOKIE = 'deplogram_session';

export interface AuthenticatedRequest extends Request {
  user?: Viewer;
  userId?: string;
}

/**
 * Restores the signed-in user for every request from the `deplogram_session`
 * cookie. The cookie holds a signed JWT; the session row is checked for
 * revocation, so signing out ends the session everywhere. The resolved user is
 * attached to the request (`req.user`, `req.userId`) — there is no shared
 * singleton current user, so every request resolves its own authenticated user.
 * Sessions survive cold starts because the JWT is verified statelessly and the
 * underlying users/sessions live in the persistent database.
 */
@Injectable()
export class SessionMiddleware implements NestMiddleware {
  constructor() {}

  use(req: Request, res: Response, next: NextFunction): void {
    const db = DatabaseService.instance;
    (req as AuthenticatedRequest).user = undefined;
    (req as AuthenticatedRequest).userId = undefined;
    const token = req.cookies?.[SESSION_COOKIE] ?? null;
    if (!token || !db) return next();
    Promise.resolve()
      .then(() => db.getSession(token))
      .then((session) => {
        if (!session) {
          // Remove expired, revoked, or malformed session cookies so the
          // browser does not keep sending an unusable credential forever.
          res.setHeader('Set-Cookie', this.expiredSessionCookie());
          return;
        }
        (req as AuthenticatedRequest).userId = session.userId;
        return db.getUser(session.userId);
      })
      .then((user) => {
        if (user) {
          (req as AuthenticatedRequest).user = {
            id: user.id,
            name: user.name,
            email: user.email,
            image: user.image,
          };
        }
      })
      .catch(() => {
        // A malformed or revoked session simply means no authenticated user.
      })
      .finally(() => {
        if (db && token) void db.touchSession(token);
        next();
      });
  }

  private expiredSessionCookie(): string {
    const secure = process.env.NODE_ENV === 'production' || Boolean(process.env.VERCEL);
    return [
      `${SESSION_COOKIE}=`,
      'Path=/',
      'HttpOnly',
      'Max-Age=0',
      ...(secure ? ['Secure'] : []),
      `SameSite=${secure ? 'None' : 'Lax'}`,
    ].join('; ');
  }
}

export { SESSION_COOKIE };
