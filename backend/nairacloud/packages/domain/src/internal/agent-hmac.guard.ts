import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Request } from 'express';
import { AppError, hmacSha256Hex, timingSafeEqualStr } from '@nairacloud/common';

@Injectable()
export class AgentHmacGuard implements CanActivate {
  constructor(private readonly config: ConfigService) {}

  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<Request & { rawBody?: Buffer }>();
    const ts = req.headers['x-timestamp'] as string | undefined;
    const sig = req.headers['x-signature'] as string | undefined;
    if (!ts || !sig) {
      throw new AppError('AGENT_AUTH', 'Missing agent authentication headers', 401);
    }
    const tsNum = Number(ts);
    if (!Number.isFinite(tsNum) || Math.abs(Date.now() / 1000 - tsNum) > 300) {
      throw new AppError('AGENT_AUTH', 'Stale agent timestamp', 401);
    }
    const secret = this.config.getOrThrow<string>('AGENT_HMAC_SECRET');
    const path = req.originalUrl.split('?')[0];
    const body = req.rawBody ? req.rawBody.toString('utf8') : '';
    const expected = hmacSha256Hex(secret, `${ts}${req.method.toUpperCase()}${path}${body}`);
    if (!timingSafeEqualStr(expected, sig)) {
      throw new AppError('AGENT_AUTH', 'Invalid agent signature', 401);
    }
    return true;
  }
}
