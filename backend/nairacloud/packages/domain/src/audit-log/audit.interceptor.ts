import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Request } from 'express';
import { Observable, tap } from 'rxjs';
import { AUDIT_KEY, type AuditMeta, type AuthenticatedUser } from '@nairacloud/common';
import { AuditLogService } from './audit-log.service';

@Injectable()
export class AuditInterceptor implements NestInterceptor {
  constructor(
    private readonly reflector: Reflector,
    private readonly audit: AuditLogService,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const meta = this.reflector.getAllAndOverride<AuditMeta>(AUDIT_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!meta) return next.handle();
    const req = context.switchToHttp().getRequest<Request>();
    const user = req.user as AuthenticatedUser | undefined;
    return next.handle().pipe(
      tap(() => {
        void this.audit.write({
          userId: user?.id,
          action: meta.action,
          resource: meta.resource,
          metadata: {
            method: req.method,
            path: req.originalUrl,
            params: req.params,
            authMethod: user?.authMethod,
            ...(user?.authMethod === 'agent_key'
              ? {
                  agentKeyId: user.agentKeyId,
                  agentKeyName: user.agentKeyName,
                  customerId: user.id,
                  customerEmail: user.email,
                }
              : {}),
          },
          ip: (req.headers['x-forwarded-for'] as string)?.split(',')[0] ?? req.ip,
          userAgent: req.headers['user-agent'],
        });
      }),
    );
  }
}
