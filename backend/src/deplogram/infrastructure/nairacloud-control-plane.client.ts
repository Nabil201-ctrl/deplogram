import { Injectable, BadGatewayException, ServiceUnavailableException } from '@nestjs/common';
import { createHash, createHmac, randomBytes } from 'node:crypto';

type ControlPlaneConfig = {
  baseUrl?: string;
  partnerToken?: string;
  timeoutMs?: number;
};

export type NairaCloudControlPlaneStatus = {
  configured: boolean;
  reachable: boolean;
  provisioningEnabled: boolean;
  checkedAt: string;
  message: string;
};

export type NairaCloudPlan = {
  id: string;
  slug?: string;
  name?: string;
  priceNgn?: number;
  status?: string;
  cpu?: number;
  ramMb?: number;
  storageGb?: number;
  dedicated?: boolean;
};

export type NairaCloudInstance = {
  id?: string;
  _id?: string;
  hostname?: string;
  status?: string;
  region?: string;
  plan?: { cpu?: number; ramMb?: number; storageGb?: number };
  allocatedCpu?: number;
  allocatedRamMb?: number;
  allocatedStorageGb?: number;
  cpu?: number;
  ramMb?: number;
  storageGb?: number;
};

/**
 * Server-to-server adapter for NairaCloud's documented hosting-partner API.
 * The nc_partner_ token is a platform credential and must never reach a browser.
 */
@Injectable()
export class NairaCloudControlPlaneClient {
  private readonly config: Required<ControlPlaneConfig> = {
    baseUrl: (process.env.NAIRACLOUD_API_URL ?? process.env.NAIRACLOUD_CONTROL_PLANE_URL ?? '').replace(/\/$/, ''),
    partnerToken: process.env.NAIRACLOUD_PARTNER_TOKEN ?? '',
    timeoutMs: Math.min(30_000, Math.max(1_000, Number(process.env.NAIRACLOUD_API_TIMEOUT_MS) || 8000)),
  };
  private readonly fetcher: typeof fetch = fetch;
  private readonly serviceId = process.env.DEPLOGRAM_SERVICE_ID ?? '';
  private readonly serviceSecret = process.env.DEPLOGRAM_SERVICE_SECRET ?? '';

  isInternalConfigured(): boolean {
    if (!this.serviceId || !this.serviceSecret || !this.config.baseUrl) return false;
    try {
      const base = new URL(this.config.baseUrl);
      return base.protocol === 'https:' ||
        (base.protocol === 'http:' && ['localhost', '127.0.0.1', '::1'].includes(base.hostname));
    } catch {
      return false;
    }
  }

  private organizationIdForWorkspace(workspaceId: string): string {
    return `dplg_${createHash('sha256').update(workspaceId).digest('hex').slice(0, 40)}`;
  }

  private async internalRequest<T>(
    method: 'GET' | 'POST',
    pathAndQuery: string,
    payload?: unknown,
    timeoutMs = this.config.timeoutMs,
  ): Promise<T> {
    if (!this.isInternalConfigured()) {
      throw new ServiceUnavailableException('Deplogram internal infrastructure service credentials are not configured.');
    }
    if (!pathAndQuery.startsWith('/internal/v1/') || pathAndQuery.includes('#') || pathAndQuery.includes('\\')) {
      throw new ServiceUnavailableException('Invalid internal infrastructure API path.');
    }
    let target: URL;
    try {
      const base = new URL(this.config.baseUrl);
      target = new URL(pathAndQuery, base);
      if (target.origin !== base.origin || target.username || target.password || !target.pathname.startsWith('/internal/v1/')) {
        throw new Error('origin or path mismatch');
      }
    } catch {
      throw new ServiceUnavailableException('Internal infrastructure URL must be a valid HTTPS origin.');
    }
    const body = payload === undefined ? '' : JSON.stringify(payload);
    const timestamp = String(Date.now());
    const nonce = randomBytes(24).toString('hex');
    const bodyHash = createHash('sha256').update(body).digest('hex');
    const canonical = [this.serviceId, timestamp, nonce, method, pathAndQuery, bodyHash].join('\n');
    const signature = createHmac('sha256', this.serviceSecret).update(canonical).digest('hex');
    let response: Response;
    try {
      response = await this.fetcher(target, {
        method,
        headers: {
          accept: 'application/json',
          'x-nairacloud-service-id': this.serviceId,
          'x-nairacloud-timestamp': timestamp,
          'x-nairacloud-nonce': nonce,
          'x-nairacloud-signature': signature,
          ...(body ? { 'content-type': 'application/json' } : {}),
        },
        ...(body ? { body } : {}),
        signal: AbortSignal.timeout(timeoutMs),
        redirect: 'error',
      });
    } catch {
      throw new BadGatewayException('Unable to reach the private NairaCloud infrastructure service.');
    }
    const responseText = await response.text();
    if (!response.ok) throw new BadGatewayException(`Private NairaCloud infrastructure service returned HTTP ${response.status}.`);
    if (!responseText) return undefined as T;
    try { return this.unwrap<T>(JSON.parse(responseText)); }
    catch { throw new BadGatewayException('Private infrastructure service returned an invalid response.'); }
  }

  isConfigured(): boolean {
    if (!this.config.partnerToken.startsWith('nc_partner_')) return false;
    try {
      const base = new URL(this.config.baseUrl);
      return base.protocol === 'https:' ||
        (base.protocol === 'http:' && ['localhost', '127.0.0.1', '::1'].includes(base.hostname));
    } catch {
      return false;
    }
  }

  /**
   * Reads a public NairaCloud catalog endpoint (no partner credential needed),
   * e.g. `/v1/plans`. The partner token is only required for provisioning and
   * billing calls.
   */
  async publicGet<T>(pathAndQuery: string): Promise<T> {
    let target: URL;
    try {
      const base = new URL(this.config.baseUrl);
      target = new URL(pathAndQuery, base);
      if (
        target.origin !== base.origin ||
        target.username ||
        target.password ||
        !target.pathname.startsWith('/v1/') ||
        pathAndQuery.includes('#') ||
        pathAndQuery.includes('\\')
      ) {
        throw new Error('origin or path mismatch');
      }
      if (base.protocol !== 'https:' && base.hostname !== 'localhost' && base.hostname !== '127.0.0.1') {
        throw new Error('HTTPS required');
      }
    } catch {
      throw new ServiceUnavailableException('NairaCloud API URL must be a valid HTTPS origin.');
    }

    let response: Response;
    try {
      response = await this.fetcher(target, {
        method: 'GET',
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(this.config.timeoutMs),
        redirect: 'error',
      });
    } catch {
      throw new BadGatewayException('Unable to reach the NairaCloud API.');
    }
    if (!response.ok) {
      throw new BadGatewayException(`NairaCloud API returned HTTP ${response.status}.`);
    }
    const text = await response.text();
    if (!text) return undefined as T;
    try {
      return JSON.parse(text) as T;
    } catch {
      throw new BadGatewayException('NairaCloud API returned an invalid response.');
    }
  }

  async request<T>(
    method: 'GET' | 'POST' | 'DELETE',
    pathAndQuery: string,
    payload?: unknown,
    workspaceId?: string,
    timeoutMs?: number,
  ): Promise<T> {
    if (!this.isConfigured()) {
      throw new ServiceUnavailableException('NairaCloud partner integration is not configured.');
    }
    if (!pathAndQuery.startsWith('/v1/') || pathAndQuery.includes('#') || pathAndQuery.includes('\\')) {
      throw new ServiceUnavailableException('Invalid NairaCloud API path.');
    }

    let target: URL;
    try {
      const base = new URL(this.config.baseUrl);
      target = new URL(pathAndQuery, base);
      if (target.origin !== base.origin || target.username || target.password || !target.pathname.startsWith('/v1/')) {
        throw new Error('origin or path mismatch');
      }
      if (base.protocol !== 'https:' && base.hostname !== 'localhost' && base.hostname !== '127.0.0.1') {
        throw new Error('HTTPS required');
      }
    } catch {
      throw new ServiceUnavailableException('NairaCloud API URL must be a valid HTTPS origin.');
    }

    const body = payload === undefined ? undefined : JSON.stringify(payload);
    let response: Response;
    try {
      response = await this.fetcher(target, {
        method,
        headers: {
          accept: 'application/json',
          authorization: `Bearer ${this.config.partnerToken}`,
          ...(workspaceId ? { 'x-nairacloud-workspace-id': workspaceId } : {}),
          ...(body ? { 'content-type': 'application/json' } : {}),
        },
        ...(body ? { body } : {}),
        signal: AbortSignal.timeout(timeoutMs ?? this.config.timeoutMs),
        redirect: 'error',
      });
    } catch {
      throw new BadGatewayException('Unable to reach the NairaCloud API.');
    }

    const responseText = await response.text();
    if (!response.ok) {
      // Do not forward upstream response bodies: they may contain internal details.
      throw new BadGatewayException(`NairaCloud API returned HTTP ${response.status}.`);
    }
    if (!responseText) return undefined as T;
    try {
      return JSON.parse(responseText) as T;
    } catch {
      throw new BadGatewayException('NairaCloud API returned an invalid response.');
    }
  }

  private unwrap<T>(response: any): T {
    return (response && typeof response === 'object' && 'data' in response
      ? response.data
      : response) as T;
  }

  /** Public/partner catalog; used to pick the free-tier plan at allocation time. */
  async listPlans(): Promise<NairaCloudPlan[]> {
    const response = await this.request<unknown>('GET', '/v1/plans');
    const data = this.unwrap<any>(response);
    if (Array.isArray(data)) return data as NairaCloudPlan[];
    if (Array.isArray(data?.items)) return data.items as NairaCloudPlan[];
    if (Array.isArray(data?.plans)) return data.plans as NairaCloudPlan[];
    return [];
  }

  /** Provision an instance under the partner billing principal (no per-instance checkout). */
  async createInstance(
    input: {
      planId: string;
      image: string;
      imageType?: 'os' | 'app';
      hostname?: string;
      region?: string;
      authMethod?: 'ssh-key' | 'password';
      rootPassword?: string;
      env?: Record<string, string>;
    },
    workspaceId: string,
  ): Promise<NairaCloudInstance> {
    const response = await this.request<unknown>('POST', '/v1/instances', input, workspaceId, 30_000);
    const data = this.unwrap<any>(response);
    return (data?.instance ?? data) as NairaCloudInstance;
  }

  async getInstance(id: string, workspaceId: string): Promise<NairaCloudInstance> {
    const response = await this.request<unknown>(
      'GET',
      `/v1/instances/${encodeURIComponent(id)}`,
      undefined,
      workspaceId,
    );
    const data = this.unwrap<any>(response);
    return (data?.instance ?? data) as NairaCloudInstance;
  }

  async submitRelease(input: {
    deploymentId: string;
    instanceId: string;
    projectId: string;
    artifactBase64: string;
    sha256: string;
    buildCommand?: string | null;
    rootDirectory?: string | null;
    stripTopLevel?: boolean;
    env?: Record<string, string>;
    startCommand: string;
    port: number;
    healthPath?: string;
  }, workspaceId: string): Promise<{ id: string; deploymentId: string; status: string; url?: string | null; artifactSha256?: string | null }> {
    const organizationId = this.organizationIdForWorkspace(workspaceId);
    const path = `/internal/v1/platform/workspaces/${encodeURIComponent(workspaceId)}/organizations/${encodeURIComponent(organizationId)}/releases`;
    return this.internalRequest('POST', path, input, 60_000);
  }

  async rollbackRelease(
    releaseId: string,
    deploymentId: string,
    workspaceId: string,
  ): Promise<{ id: string; deploymentId: string; status: string; artifactSha256?: string | null }> {
    const organizationId = this.organizationIdForWorkspace(workspaceId);
    const path = `/internal/v1/platform/workspaces/${encodeURIComponent(workspaceId)}/organizations/${encodeURIComponent(organizationId)}/releases/${encodeURIComponent(releaseId)}/rollback`;
    return this.internalRequest('POST', path, { deploymentId }, 30_000);
  }

  async getRelease(releaseId: string, workspaceId: string): Promise<{
    id: string;
    deploymentId: string;
    instanceId: string;
    url?: string | null;
    artifactSha256: string | null;
    status: string;
    isActive: boolean;
    error: string | null;
  }> {
    const organizationId = this.organizationIdForWorkspace(workspaceId);
    const path = `/internal/v1/platform/workspaces/${encodeURIComponent(workspaceId)}/organizations/${encodeURIComponent(organizationId)}/releases/${encodeURIComponent(releaseId)}`;
    return this.internalRequest('GET', path);
  }

  async status(): Promise<NairaCloudControlPlaneStatus> {
    const checkedAt = new Date().toISOString();
    if (!this.isConfigured()) {
      return {
        configured: false,
        reachable: false,
        provisioningEnabled: false,
        checkedAt,
        message: 'The internal NairaCloud control-plane URL and partner credential have not been configured.',
      };
    }
    try {
      await this.request<unknown>('GET', '/v1/plans');
      return {
        configured: true,
        reachable: true,
        provisioningEnabled: true,
        checkedAt,
        message: 'NairaCloud partner API is reachable.',
      };
    } catch {
      return {
        configured: true,
        reachable: false,
        provisioningEnabled: false,
        checkedAt,
        message: 'NairaCloud partner API is unreachable or rejected the partner credential.',
      };
    }
  }
}
