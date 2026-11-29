import { createHash, createHmac, randomUUID } from 'node:crypto';
import { BadGatewayException, Injectable, ServiceUnavailableException } from '@nestjs/common';

type ControlPlaneConfig = {
  baseUrl?: string;
  serviceId?: string;
  secret?: string;
  timeoutMs?: number;
};

export type NairaCloudControlPlaneStatus = {
  configured: boolean;
  reachable: boolean;
  provisioningEnabled: boolean;
  checkedAt: string;
  message: string;
};

export function signNairaCloudRequest(input: {
  serviceId: string;
  secret: string;
  timestamp: string;
  nonce: string;
  method: string;
  pathAndQuery: string;
  body: string;
}): string {
  const bodyHash = createHash('sha256').update(input.body).digest('hex');
  const canonical = [
    input.serviceId,
    input.timestamp,
    input.nonce,
    input.method.toUpperCase(),
    input.pathAndQuery,
    bodyHash,
  ].join('\n');
  return createHmac('sha256', input.secret).update(canonical).digest('hex');
}

@Injectable()
export class NairaCloudControlPlaneClient {
  private readonly config: Required<ControlPlaneConfig> = {
    baseUrl: process.env.NAIRACLOUD_CONTROL_PLANE_URL ?? '',
    serviceId: process.env.NAIRACLOUD_SERVICE_ID ?? '',
    secret: process.env.NAIRACLOUD_SERVICE_SECRET ?? '',
    timeoutMs: Math.min(30_000, Math.max(1_000, Number(process.env.NAIRACLOUD_CONTROL_PLANE_TIMEOUT_MS) || 8000)),
  };
  private readonly fetcher: typeof fetch = fetch;

  isConfigured(): boolean {
    return Boolean(this.config.baseUrl && this.config.serviceId && this.config.secret);
  }

  async request<T>(method: 'GET' | 'POST' | 'PATCH' | 'DELETE', pathAndQuery: string, payload?: unknown): Promise<T> {
    if (!this.isConfigured()) {
      throw new ServiceUnavailableException('Managed compute control plane is not configured.');
    }
    if (!pathAndQuery.startsWith('/internal/v1/') || pathAndQuery.includes('#')) {
      throw new ServiceUnavailableException('Invalid internal control-plane path.');
    }

    let target: URL;
    try {
      target = new URL(pathAndQuery, this.config.baseUrl);
      const base = new URL(this.config.baseUrl);
      if (target.origin !== base.origin || target.username || target.password || !target.pathname.startsWith('/internal/v1/')) throw new Error('origin or path mismatch');
      if (base.protocol !== 'https:' && base.hostname !== 'localhost' && base.hostname !== '127.0.0.1') {
        throw new Error('HTTPS is required for non-local control-plane connections');
      }
    } catch {
      throw new ServiceUnavailableException('Managed compute control-plane URL must be a valid HTTPS origin.');
    }

    const body = payload === undefined ? '' : JSON.stringify(payload);
    const timestamp = String(Date.now());
    const nonce = randomUUID();
    const signature = signNairaCloudRequest({
      serviceId: this.config.serviceId,
      secret: this.config.secret,
      timestamp,
      nonce,
      method,
      pathAndQuery: target.pathname + target.search,
      body,
    });

    let response: Response;
    try {
      response = await this.fetcher(target, {
        method,
        headers: {
          accept: 'application/json',
          'content-type': 'application/json',
          'x-nairacloud-service-id': this.config.serviceId,
          'x-nairacloud-timestamp': timestamp,
          'x-nairacloud-nonce': nonce,
          'x-nairacloud-signature': signature,
        },
        ...(body ? { body } : {}),
        signal: AbortSignal.timeout(this.config.timeoutMs),
        redirect: 'error',
      });
    } catch {
      throw new BadGatewayException('Unable to reach the managed compute control plane.');
    }

    const responseText = await response.text();
    if (!response.ok) {
      throw new BadGatewayException(`Managed compute control plane returned HTTP ${response.status}.`);
    }
    if (!responseText) return undefined as T;
    try {
      return JSON.parse(responseText) as T;
    } catch {
      throw new BadGatewayException('Managed compute control plane returned an invalid response.');
    }
  }

  async status(): Promise<NairaCloudControlPlaneStatus> {
    const checkedAt = new Date().toISOString();
    if (!this.isConfigured()) {
      return {
        configured: false,
        reachable: false,
        provisioningEnabled: false,
        checkedAt,
        message: 'Managed compute connection has not been configured.',
      };
    }
    try {
      const health = await this.request<{ provisioningEnabled?: boolean }>(
        'GET',
        '/internal/v1/platform/health',
      );
      return {
        configured: true,
        reachable: true,
        provisioningEnabled: health?.provisioningEnabled === true,
        checkedAt,
        message: health?.provisioningEnabled === true
          ? 'Managed compute control plane is reachable and provisioning is enabled.'
          : 'Managed compute control plane is reachable; new provisioning is disabled by the operator.',
      };
    } catch {
      return {
        configured: true,
        reachable: false,
        provisioningEnabled: false,
        checkedAt,
        message: 'Managed compute control plane is not reachable or has rejected service authentication.',
      };
    }
  }
}
