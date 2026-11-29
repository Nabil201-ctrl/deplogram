import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import {
  CanActivate,
  ExecutionContext,
  Injectable,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Request } from 'express';
import Redis from 'ioredis';
import { injectRedis } from '../redis/redis.module';

type RawRequest = Request & { rawBody?: Buffer };

@Injectable()
export class PlatformServiceHmacGuard implements CanActivate {
  private readonly toleranceMs = 5 * 60_000;

  constructor(
    private readonly config: ConfigService,
    @injectRedis() private readonly redis: Redis,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<RawRequest>();
    const serviceId = this.header(req, 'x-nairacloud-service-id');
    const timestamp = this.header(req, 'x-nairacloud-timestamp');
    const nonce = this.header(req, 'x-nairacloud-nonce');
    const signature = this.header(req, 'x-nairacloud-signature');

    const expectedServiceId = this.config.get<string>('DEPLOGRAM_SERVICE_ID');
    const secret = this.config.get<string>('DEPLOGRAM_SERVICE_SECRET');
    if (!expectedServiceId || !secret) {
      throw new ServiceUnavailableException('Platform service authentication is not configured.');
    }
    if (serviceId !== expectedServiceId || !timestamp || !nonce || !signature) {
      throw new UnauthorizedException('Invalid platform service credentials.');
    }

    const timestampMs = Number(timestamp);
    if (
      !/^\d{13}$/.test(timestamp) ||
      !Number.isSafeInteger(timestampMs) ||
      Math.abs(Date.now() - timestampMs) > this.toleranceMs
    ) {
      throw new UnauthorizedException('Platform service request timestamp is invalid or expired.');
    }
    if (!/^[a-f0-9]{64}$/i.test(signature) || nonce.length < 16 || nonce.length > 128) {
      throw new UnauthorizedException('Platform service request authentication is invalid.');
    }

    const pathAndQuery = req.originalUrl;
    if (!pathAndQuery.startsWith('/internal/v1/') || pathAndQuery.includes('#')) {
      throw new UnauthorizedException('Platform service path is not allowed.');
    }
    const body = req.rawBody ?? Buffer.alloc(0);
    const bodyHash = createHash('sha256').update(body).digest('hex');
    const canonical = [
      serviceId,
      timestamp,
      nonce,
      req.method.toUpperCase(),
      pathAndQuery,
      bodyHash,
    ].join('\n');
    const expected = createHmac('sha256', secret).update(canonical).digest();
    const supplied = Buffer.from(signature, 'hex');
    if (supplied.length !== expected.length || !timingSafeEqual(expected, supplied)) {
      throw new UnauthorizedException('Invalid platform service signature.');
    }

    try {
      if (this.redis.status !== 'ready') {
        throw new ServiceUnavailableException('Platform service replay protection is unavailable.');
      }
      const replayKey = `nairacloud:platform-service:nonce:${serviceId}:${nonce}`;
      const stored = await this.redis.set(replayKey, '1', 'PX', this.toleranceMs * 2, 'NX');
      if (stored !== 'OK') {
        throw new UnauthorizedException('Platform service request has already been used.');
      }
    } catch (error) {
      if (error instanceof UnauthorizedException || error instanceof ServiceUnavailableException) throw error;
      // Replay protection is mandatory. Never fall back to in-memory state or
      // accept a request when Redis is unavailable.
      throw new ServiceUnavailableException('Platform service replay protection is unavailable.');
    }

    return true;
  }

  private header(req: Request, name: string): string | undefined {
    const value = req.headers[name];
    return Array.isArray(value) ? value[0] : value;
  }
}
