import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { AuthenticatedUser } from '../types';
import { AppError } from '../types';
import { MFA_REQUIRED_KEY } from '../decorators/mfa.decorator';

/**
 * Enforces that an interactive (JWT) session has completed an MFA challenge
 * (`request.user.mfa === true`) on any route decorated with `@MfaRequired()`.
 *
 * Machine / non-interactive auth methods (api_key, agent_key, partner_token)
 * are intentionally exempt — they are already tightly controlled and
 * non-interactive.
 */
@Injectable()
export class MfaGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const required = this.reflector.getAllAndOverride<boolean>(MFA_REQUIRED_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!required) return true;

    const user = context.switchToHttp().getRequest().user as AuthenticatedUser | undefined;
    if (!user) return true;

    if (user.authMethod !== 'jwt') return true;

    if (!user.mfa) {
      throw new AppError('MFA_REQUIRED', 'Multi-factor authentication required', 401);
    }
    return true;
  }
}
