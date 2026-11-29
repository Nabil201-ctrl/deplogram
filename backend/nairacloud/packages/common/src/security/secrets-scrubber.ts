/**
 * Secrets scrubber for log sanitization (layer 7: secrets management).
 *
 * Removes sensitive data from log output before it reaches stdout/stderr:
 * - API keys, bearer tokens, HMAC secrets
 * - Passwords, private keys, certificates
 * - Credit card numbers, PII
 * - Database connection strings
 */

import { Injectable, Logger as NestLogger } from '@nestjs/common';

type ScrubPattern = { pattern: RegExp; replacement: string };

const SCRUB_PATTERNS: ScrubPattern[] = [
  // JWT tokens (three base64url parts) - specific first
  {
    pattern: /eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g,
    replacement: 'eyJ***REDACTED***',
  },
  // Bearer tokens with "Bearer " prefix
  { pattern: /\bBearer\s+[A-Za-z0-9_\-+=/.]{16,}/gi, replacement: 'Bearer ***REDACTED***' },
  // Authorization header with Bearer
  {
    pattern: /\bAuthorization:\s*Bearer\s+[A-Za-z0-9_\-+=/.]{16,}/gi,
    replacement: 'Authorization: Bearer ***REDACTED***',
  },
  // HMAC signatures (64+ hex chars)
  { pattern: /\b([a-f0-9]{64,})\b/gi, replacement: '***HMAC***' },
  // AWS keys
  { pattern: /\b(AKIA[0-9A-Z]{16})\b/g, replacement: '***AWS_KEY***' },
  { pattern: /\b([A-Za-z0-9/+=]{40})\b/g, replacement: '***AWS_SECRET***' },
  // Private keys (PEM)
  {
    pattern:
      /-----BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY-----[\s\S]*?-----END (RSA |EC |OPENSSH )?PRIVATE KEY-----/gi,
    replacement: '-----BEGIN PRIVATE KEY-----\n***REDACTED***\n-----END PRIVATE KEY-----',
  },
  // Certificates
  {
    pattern: /-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/gi,
    replacement: '-----BEGIN CERTIFICATE-----\n***REDACTED***\n-----END CERTIFICATE-----',
  },
  // SSH keys
  {
    pattern: /ssh-(rsa|dss|ed25519|ecdsa) [A-Za-z0-9+/]+[=]{0,2}/g,
    replacement: 'ssh-$1 ***REDACTED***',
  },
  // Generic key=value patterns (after specific ones)
  {
    pattern:
      /\b(bearer|api[_-]?key|secret|token|password|passwd|pwd|auth[_-]?token)\s*[:=]\s*["']?[A-Za-z0-9_\-+=/.]{16,}["']?/gi,
    replacement: '$1=***REDACTED***',
  },
  {
    pattern:
      /\b(key|secret|token|password|pwd|api[_-]?key|access[_-]?token|refresh[_-]?token|private[_-]?key)\s*[:=]\s*["']?[A-Za-z0-9_\-+=/.]{20,}["']?/gi,
    replacement: '$1=***REDACTED***',
  },
  // Credit card numbers (Luhn-validated patterns, basic)
  { pattern: /\b(?:\d[ -]*?){13,16}\b/g, replacement: '***CARD***' },
  // SSN-like
  { pattern: /\b\d{3}-\d{2}-\d{4}\b/g, replacement: '***-**-****' },
  // Database URLs with credentials
  { pattern: /(mongodb|postgres|mysql|redis):\/\/[^:]+:[^@]+@/gi, replacement: '$1://***:***@' },
  // Connection strings with pwd
  { pattern: /(password|pwd|secret)=[^;&\s]+/gi, replacement: '$1=***REDACTED***' },
];

@Injectable()
export class SecretsScrubber {
  private readonly logger = new NestLogger(SecretsScrubber.name);

  /**
   * Scrub sensitive data from a string.
   * @param input The string to scrub
   * @returns Scrubbed string
   */
  scrub(input: string): string {
    if (!input || typeof input !== 'string') {
      return input as string;
    }
    let out = input;
    for (const { pattern, replacement } of SCRUB_PATTERNS) {
      out = out.replace(pattern, replacement);
    }
    return out;
  }

  /**
   * Scrub an object recursively (for structured logging).
   * @param obj The object to scrub
   * @returns Scrubbed object (new object, original not mutated)
   */
  scrubObject<T>(obj: T): T {
    if (obj === null || obj === undefined) {
      return obj;
    }
    if (typeof obj === 'string') {
      return this.scrub(obj) as T;
    }
    if (Array.isArray(obj)) {
      return obj.map((item) => this.scrubObject(item)) as T;
    }
    if (typeof obj === 'object') {
      const scrubbed: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(obj)) {
        // Keys that commonly contain secrets - scrub the entire value
        const sensitiveKeys = [
          'password',
          'pwd',
          'secret',
          'token',
          'apiKey',
          'apikey',
          'hmac',
          'signature',
          'privateKey',
          'private_key',
          'accessToken',
          'access_token',
          'refreshToken',
          'refresh_token',
          'authorization',
          'cookie',
          'session',
          'jwt',
          'bearer',
          'creditCard',
          'credit_card',
          'cardNumber',
          'card_number',
          'cvv',
          'ssn',
          'databaseUrl',
          'database_url',
          'connectionString',
          'connection_string',
        ];
        const isSensitiveKey = sensitiveKeys.some((k) =>
          key.toLowerCase().includes(k.toLowerCase()),
        );
        if (isSensitiveKey && typeof value === 'string' && value.length > 0) {
          scrubbed[key] = '***REDACTED***';
        } else {
          scrubbed[key] = this.scrubObject(value);
        }
      }
      return scrubbed as T;
    }
    return obj;
  }
}

/**
 * Logger wrapper that scrubs all output before delegating to NestJS Logger.
 * Usage: inject ScrubbingLogger instead of Logger, or use createScrubbingLogger().
 */
export class ScrubbingLogger {
  private readonly scrubber = new SecretsScrubber();
  private readonly logger: NestLogger;

  constructor(context?: string) {
    this.logger = context ? new NestLogger(context) : new NestLogger();
  }

  log(message: any, ...optionalParams: any[]): void {
    const [scrubbedMessage, ...scrubbedParams] = this.scrubArgs(message, optionalParams);
    this.logger.log(scrubbedMessage, ...scrubbedParams);
  }

  error(message: any, trace?: string, ...optionalParams: any[]): void {
    const [scrubbedMessage, ...scrubbedParams] = this.scrubArgs(message, optionalParams);
    this.logger.error(scrubbedMessage, trace, ...scrubbedParams);
  }

  warn(message: any, ...optionalParams: any[]): void {
    const [scrubbedMessage, ...scrubbedParams] = this.scrubArgs(message, optionalParams);
    this.logger.warn(scrubbedMessage, ...scrubbedParams);
  }

  debug(message: any, ...optionalParams: any[]): void {
    const [scrubbedMessage, ...scrubbedParams] = this.scrubArgs(message, optionalParams);
    this.logger.debug(scrubbedMessage, ...scrubbedParams);
  }

  verbose(message: any, ...optionalParams: any[]): void {
    const [scrubbedMessage, ...scrubbedParams] = this.scrubArgs(message, optionalParams);
    this.logger.verbose(scrubbedMessage, ...scrubbedParams);
  }

  private scrubArgs(message: any, optionalParams: any[]): any {
    const scrubbedMessage = this.scrubber.scrubObject(message);
    const scrubbedParams = optionalParams.map((p) => this.scrubber.scrubObject(p));
    return [scrubbedMessage, ...scrubbedParams];
  }

  /** Expose the underlying NestJS logger for advanced use (e.g., setLogLevels). */
  getNestLogger(): NestLogger {
    return this.logger;
  }
}

/** Factory for creating a scrubbing logger with a context. */
export function createScrubbingLogger(context?: string): ScrubbingLogger {
  return new ScrubbingLogger(context);
}

export { SCRUB_PATTERNS };
