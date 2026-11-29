import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { AppError, type AuthenticatedUser } from '@nairacloud/common';
import { Request } from 'express';

const SAFE = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Phase-1 CS agent may read customer-scoped data and create/reply to support tickets.
 * Lifecycle / billing mutations stay blocked until audited action endpoints ship.
 */
const ALLOWED_MUTATIONS: Array<{ method: string; pattern: RegExp }> = [
  { method: 'POST', pattern: /^\/v1\/support\/?$/ },
  { method: 'POST', pattern: /^\/v1\/support\/[^/]+\/reply\/?$/ },
  { method: 'POST', pattern: /^\/v1\/support\/[^/]+\/messages\/?$/ },
];

@Injectable()
export class AgentMutationGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<Request>();
    const user = req.user as AuthenticatedUser | undefined;
    if (!user || user.authMethod !== 'agent_key') return true;

    const method = req.method.toUpperCase();
    if (SAFE.has(method)) return true;

    const path = (req.originalUrl ?? req.url ?? req.path ?? '').split('?')[0];
    const allowed = ALLOWED_MUTATIONS.some(
      (rule) => rule.method === method && rule.pattern.test(path),
    );
    if (!allowed) {
      throw new AppError(
        'AGENT_ACTION_NOT_ALLOWED',
        'This action is not enabled for the CS agent in phase 1',
        403,
      );
    }
    return true;
  }
}
