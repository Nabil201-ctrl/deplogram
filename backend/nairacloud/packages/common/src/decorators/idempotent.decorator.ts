import { SetMetadata } from '@nestjs/common';

export const IDEMPOTENT_KEY = 'isIdempotent';

export interface IdempotentOptions {
  /** Custom key generator: (req, body) => string. Defaults to Idempotency-Key header or body.reference. */
  keyGenerator?: (req: any, body: any) => string;
  /** TTL in seconds for the idempotency record (default 24h). */
  ttlSeconds?: number;
  /** If true, replay returns the cached response without re-executing the handler. */
  replayResponse?: boolean;
}

export const Idempotent = (options?: IdempotentOptions) =>
  SetMetadata(IDEMPOTENT_KEY, options ?? {});
