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

    const encryptionKey = this.encryptionKey();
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

    const encrypted = this.encrypt(rawKey, encryptionKey);
    await this.db.saveNairaCloudConnection({
      userId,
      ...encrypted,
      keyHint: `${rawKey.slice(0, 12)}…`,
      updatedAt: new Date().toISOString(),
    });

    return this.status(userId);
  }

  async listInstances(userId: string) {
    const connection = await this.db.getNairaCloudConnection(userId);
    if (!connection) throw new BadRequestException('Connect your NairaCloud account first.');
    const payload = await this.authenticatedGet(connection, '/v1/instances?page=1&limit=100');
    const data = this.responseData(payload);
    const items = Array.isArray(data) ? data : Array.isArray((data as any)?.items) ? (data as any).items : [];
    return {
      items: items.map((item: any) => ({
        id: String(item.id ?? ''),
        hostname: String(item.hostname ?? ''),
        status: String(item.status ?? 'UNKNOWN'),
        ip: typeof item.ip === 'string' ? item.ip : null,
        sshPort: typeof item.sshPort === 'number' ? item.sshPort : null,
        image: typeof item.image === 'string' ? item.image : null,
        plan: item.plan && typeof item.plan === 'object' ? {
          id: String(item.plan.id ?? item.planId ?? ''),
          name: String(item.plan.name ?? 'Compute plan'),
          cpu: typeof item.plan.cpu === 'number' ? item.plan.cpu : null,
          ramMb: typeof item.plan.ramMb === 'number' ? item.plan.ramMb : null,
          storageGb: typeof item.plan.storageGb === 'number' ? item.plan.storageGb : null,
          priceNgn: typeof item.plan.priceNgn === 'number' ? item.plan.priceNgn : null,
        } : null,
        region: typeof item.node?.region === 'string' ? item.node.region : null,
        createdAt: typeof item.createdAt === 'string' ? item.createdAt : null,
      })).filter((item: any) => item.id),
    };
  }

  async listPlans(userId: string) {
    if (!(await this.db.getNairaCloudConnection(userId))) {
      throw new BadRequestException('Connect your NairaCloud account first.');
    }
    const payload = await this.publicGet('/v1/plans');
    const data = this.responseData(payload);
    const plans = Array.isArray(data) ? data : Array.isArray((data as any)?.items) ? (data as any).items : [];
    return plans.map((plan: any) => ({
      id: String(plan.id ?? ''),
      name: String(plan.name ?? 'Compute plan'),
      description: typeof plan.description === 'string' ? plan.description : null,
      cpu: typeof plan.cpu === 'number' ? plan.cpu : null,
      ramMb: typeof plan.ramMb === 'number' ? plan.ramMb : null,
      storageGb: typeof plan.storageGb === 'number' ? plan.storageGb : null,
      priceNgn: typeof plan.priceNgn === 'number' ? plan.priceNgn : null,
      currency: typeof plan.currency === 'string' ? plan.currency : 'NGN',
      locations: Array.isArray(plan.locations) ? plan.locations.filter((v: unknown) => typeof v === 'string') : [],
      osOptions: Array.isArray(plan.osOptions) ? plan.osOptions.filter((v: unknown) => typeof v === 'string') : [],
    })).filter((plan: any) => plan.id);
  }

  private async authenticatedGet(connection: { ciphertext: string; iv: string; authTag: string }, path: string) {
    const key = this.decrypt(connection);
    return this.fetchJson(path, key);
  }

  private async publicGet(path: string) {
    return this.fetchJson(path);
  }

  private async fetchJson(path: string, apiKey?: string): Promise<unknown> {
    const response = await fetch(new URL(path, this.apiOrigin()), {
      method: 'GET',
      headers: {
        accept: 'application/json',
        ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
      },
      signal: AbortSignal.timeout(8_000),
      cache: 'no-store',
      redirect: 'error',
    }).catch((error: unknown) => {
      this.logger.warn(`NairaCloud API request failed: ${error instanceof Error ? error.name : 'unknown'}`);
      throw new ServiceUnavailableException('Could not reach NairaCloud. Try again later.');
    });
    if (response.status === 401 || response.status === 403) {
      throw new UnauthorizedException('Your linked NairaCloud key is no longer authorized. Reconnect your account.');
    }
    if (!response.ok) {
      this.logger.warn(`NairaCloud API returned HTTP ${response.status}`);
      throw new ServiceUnavailableException('NairaCloud could not complete the request.');
    }
    return response.json();
  }

  private responseData(payload: unknown): unknown {
    if (payload && typeof payload === 'object' && 'success' in payload) {
      const envelope = payload as { success?: boolean; data?: unknown; error?: { message?: string } };
      if (envelope.success === false) {
        throw new ServiceUnavailableException(envelope.error?.message ?? 'NairaCloud request failed.');
      }
      return envelope.data;
    }
    return payload;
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

  private decrypt(connection: { ciphertext: string; iv: string; authTag: string }): string {
    const decipher = createDecipheriv(CIPHER, this.encryptionKey(), Buffer.from(connection.iv, 'base64'));
    decipher.setAuthTag(Buffer.from(connection.authTag, 'base64'));
    return Buffer.concat([
      decipher.update(Buffer.from(connection.ciphertext, 'base64')),
      decipher.final(),
    ]).toString('utf8');
  }

  private encrypt(plaintext: string, key: Buffer) {
    const iv = randomBytes(12);
    const cipher = createCipheriv(CIPHER, key, iv);
    const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    return {
      ciphertext: ciphertext.toString('base64'),
      iv: iv.toString('base64'),
      authTag: cipher.getAuthTag().toString('base64'),
    };
  }
}
