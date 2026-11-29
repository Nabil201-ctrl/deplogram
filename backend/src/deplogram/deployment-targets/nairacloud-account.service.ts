import {
  BadRequestException,
  Injectable,
  Logger,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

import { DatabaseService } from '../database/database.service.js';

const CIPHER = 'aes-256-gcm';
const KEY_PREFIX = 'nc_live_';

@Injectable()
export class NairaCloudAccountService {
  private readonly logger = new Logger(NairaCloudAccountService.name);

  constructor(private readonly db: DatabaseService) {}

  async status(userId: string) {
    const connection = await this.db.getNairaCloudConnection(userId);
    return {
      connected: Boolean(connection),
      keyHint: connection?.keyHint ?? null,
      connectedAt: connection?.updatedAt ?? null,
    };
  }

  async connect(userId: string, rawKey: string) {
    if (typeof rawKey !== 'string' || !rawKey.startsWith(KEY_PREFIX) || rawKey.length < 24 || rawKey.length > 256) {
      throw new BadRequestException('Enter a valid NairaCloud live API key.');
    }

    const origin = this.apiOrigin();
    const response = await fetch(new URL('/v1/instances?page=1&limit=1', origin), {
      method: 'GET',
      headers: { authorization: `Bearer ${rawKey}`, accept: 'application/json' },
      signal: AbortSignal.timeout(5_000),
      cache: 'no-store',
      redirect: 'error',
    }).catch((error: unknown) => {
      this.logger.warn(`NairaCloud credential verification failed: ${error instanceof Error ? error.name : 'unknown'}`);
      throw new ServiceUnavailableException('Could not verify your NairaCloud account. Try again later.');
    });

    if (response.status === 401 || response.status === 403) {
      throw new UnauthorizedException('NairaCloud rejected this API key. Check the key or create a new one.');
    }
    if (!response.ok) {
      this.logger.warn(`NairaCloud credential verification returned HTTP ${response.status}`);
      throw new ServiceUnavailableException('NairaCloud could not verify the account connection right now.');
    }

    const encrypted = this.encrypt(rawKey);
    await this.db.saveNairaCloudConnection({
      userId,
      ...encrypted,
      keyHint: `${rawKey.slice(0, 12)}…`,
      updatedAt: new Date().toISOString(),
    });

    return this.status(userId);
  }

  async disconnect(userId: string) {
    await this.db.deleteNairaCloudConnection(userId);
    return { connected: false };
  }

  private apiOrigin(): URL {
    const configured = process.env.NAIRACLOUD_API_URL?.trim();
    if (!configured) {
      throw new ServiceUnavailableException('NairaCloud integration is not configured on this deployment.');
    }
    try {
      const url = new URL(configured);
      const localHttp = process.env.NODE_ENV !== 'production' &&
        url.protocol === 'http:' &&
        ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
      if ((!localHttp && url.protocol !== 'https:') || url.username || url.password ||
          url.search || url.hash || (url.pathname !== '/' && url.pathname !== '')) {
        throw new Error('Invalid API origin');
      }
      return url;
    } catch {
      throw new ServiceUnavailableException('NairaCloud API origin is misconfigured.');
    }
  }

  private encryptionKey(): Buffer {
    const configured = process.env.NAIRACLOUD_CREDENTIAL_ENCRYPTION_KEY;
    if (!configured || !/^[a-fA-F0-9]{64}$/.test(configured)) {
      throw new ServiceUnavailableException(
        'NairaCloud credential encryption is not configured. Set NAIRACLOUD_CREDENTIAL_ENCRYPTION_KEY to a 32-byte hex key.',
      );
    }
    return Buffer.from(configured, 'hex');
  }

  private encrypt(plaintext: string) {
    const iv = randomBytes(12);
    const cipher = createCipheriv(CIPHER, this.encryptionKey(), iv);
    const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    return {
      ciphertext: ciphertext.toString('base64'),
      iv: iv.toString('base64'),
      authTag: cipher.getAuthTag().toString('base64'),
    };
  }

  // Kept private until an authorized deployment adapter needs the linked key.
  // Decryption is never exposed through an HTTP response.
  private decrypt(connection: { ciphertext: string; iv: string; authTag: string }): string {
    const decipher = createDecipheriv(CIPHER, this.encryptionKey(), Buffer.from(connection.iv, 'base64'));
    decipher.setAuthTag(Buffer.from(connection.authTag, 'base64'));
    return Buffer.concat([
      decipher.update(Buffer.from(connection.ciphertext, 'base64')),
      decipher.final(),
    ]).toString('utf8');
  }
}
