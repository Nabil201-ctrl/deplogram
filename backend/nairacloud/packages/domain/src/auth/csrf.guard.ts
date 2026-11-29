import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import { Request } from 'express';
import { AppError, IS_PUBLIC_KEY, SKIP_CSRF_KEY, timingSafeEqualStr } from '@nairacloud/common';
import type { AuthenticatedUser } from '@nairacloud/common';

const SAFE = new Set(['GET', 'HEAD', 'OPTIONS']);

@Injectable()
export class CsrfGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly config: ConfigService,
  ) {}

  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<Request>();
    if (SAFE.has(req.method.toUpperCase())) return true;

    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    const skip = this.reflector.getAllAndOverride<boolean>(SKIP_CSRF_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic || skip) return true;

    const path = req.originalUrl ?? req.url ?? '';
    if (path.startsWith('/internal') || path.includes('/webhooks/')) return true;

    const user = req.user as AuthenticatedUser | undefined;
    if (user?.authMethod === 'api_key' || user?.authMethod === 'agent_key') return true;

    const cookieName = this.config.get<string>('COOKIE_CSRF', 'nc_csrf');
    const cookie = req.cookies?.[cookieName];
    const header = (req.headers['x-csrf-token'] as string | undefined) ?? '';
    if (!cookie || !header || !timingSafeEqualStr(cookie, header)) {
      throw new AppError('CSRF_REJECTED', 'CSRF token missing or invalid', 403);
    }
    return true;
  }
}
