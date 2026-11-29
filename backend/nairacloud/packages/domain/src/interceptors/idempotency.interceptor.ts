import {
  CallHandler,
  ExecutionContext,
  ConflictException,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import { from, Observable, of } from 'rxjs';
import { map, switchMap, finalize } from 'rxjs/operators';
import { Reflector } from '@nestjs/core';
import { IDEMPOTENT_KEY, type IdempotentOptions } from '@nairacloud/common';
import { injectRedis } from '../redis/redis.module';
import Redis from 'ioredis';

/**
 * Cache entries are wrapped in a versioned envelope.
 *
 * Older releases wrote the raw handler result (and, before the Observable
 * flattening fix, occasionally a serialized Observable) straight to Redis.
 * Requiring the envelope means those legacy/poisoned values are treated as a
 * miss instead of being replayed to the client.
 */
const CACHE_VERSION = 2;
type CacheEntry = { v: typeof CACHE_VERSION; data: unknown };

function isCacheEntry(value: unknown): value is CacheEntry {
  return (
    Boolean(value) &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    (value as Partial<CacheEntry>).v === CACHE_VERSION &&
    Object.prototype.hasOwnProperty.call(value, 'data')
  );
}

@Injectable()
export class IdempotencyInterceptor implements NestInterceptor {
  constructor(
    private readonly reflector: Reflector,
    @injectRedis() private readonly redis: Redis,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<any> {
    const options = this.reflector.getAllAndOverride<IdempotentOptions>(IDEMPOTENT_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!options) {
      return next.handle();
    }

    const req = context.switchToHttp().getRequest();
    const body = req.body ?? {};
    const key =
      (options.keyGenerator ? options.keyGenerator(req, body) : undefined) ??
      req.headers['idempotency-key'] ??
      body?.reference ??
      req.headers['x-idempotency-key'] ??
      undefined;

    if (!key) {
      return next.handle();
    }

    const redisKey = `idem:${String(key)}`;
    const lockKey = `${redisKey}:lock`;
    const ttlSeconds = options.ttlSeconds ?? 24 * 3600;

    // IMPORTANT: Do not make the switchMap callback async and return an
    // Observable from it. That creates Observable<Observable<T>>, causing
    // Nest's response interceptor to serialize an Observable instead of the
    // controller result (checkout fields then appear as undefined).
    return from(this.redis.get(redisKey)).pipe(
      switchMap((cached) => {
        if (cached) {
          try {
            const parsed: unknown = JSON.parse(cached);
            // Only replay entries written by this version. Anything else
            // (raw handler results, serialized Observables, `{}`) is stale
            // and must be rebuilt.
            if (isCacheEntry(parsed)) {
              return of(parsed.data);
            }
            return from(this.redis.del(redisKey)).pipe(
              switchMap(() => this.acquireAndRun(lockKey, redisKey, ttlSeconds, next)),
            );
          } catch {
            return from(this.redis.del(redisKey)).pipe(
              switchMap(() => this.acquireAndRun(lockKey, redisKey, ttlSeconds, next)),
            );
          }
        }
        return this.acquireAndRun(lockKey, redisKey, ttlSeconds, next);
      }),
    );
  }

  private acquireAndRun(
    lockKey: string,
    redisKey: string,
    ttlSeconds: number,
    next: CallHandler,
  ): Observable<any> {
    return from(this.redis.set(lockKey, '1', 'EX', 120, 'NX')).pipe(
      switchMap((acquired) => {
        // Redis is deliberately optional in local/degraded deployments.
        if (acquired === null) return next.handle();
        if (!acquired) {
          throw new ConflictException('A request with this idempotency key is already in progress');
        }
        return next.handle().pipe(
          switchMap((result) => {
            let serialized: string | null = null;
            try {
              // `undefined` cannot be represented in JSON; do not cache
              // endpoints that return no body.
              serialized =
                result === undefined
                  ? null
                  : JSON.stringify({ v: CACHE_VERSION, data: result } satisfies CacheEntry);
            } catch {
              // Circular/Buffer payloads are valid responses but not cacheable.
              serialized = null;
            }
            if (serialized === null) return of(result);
            return from(this.redis.set(redisKey, serialized, 'EX', ttlSeconds)).pipe(
              map(() => result),
            );
          }),
          // Failed requests must remain retryable and must not be cached.
          finalize(() => {
            void this.redis.del(lockKey).catch(() => undefined);
          }),
        );
      }),
    );
  }
}
