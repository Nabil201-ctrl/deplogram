import { Injectable, BadGatewayException, ServiceUnavailableException } from '@nestjs/common';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import type { InfrastructureExecutionPort } from './infrastructure-execution.port.js';

type InstanceExecLogs = Awaited<ReturnType<InfrastructureExecutionPort['execInstanceLogs']>>;

type ControlPlaneConfig = {
  baseUrl?: string;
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
  ip?: string;
  node?: { ip?: string | null; ipv6?: string | null };
  nodeIp?: string | null;
  nodeIpv6?: string | null;
  plan?: { cpu?: number; ramMb?: number; storageGb?: number };
  allocatedCpu?: number;
  allocatedRamMb?: number;
  allocatedStorageGb?: number;
  cpu?: number;
  ramMb?: number;
  storageGb?: number;
};

/**
 * Server-to-server adapter for Deplogram's private NairaCloud infrastructure API.
 * Every request is signed with a short-lived, replay-protected HMAC identity.
 */
@Injectable()
export class NairaCloudControlPlaneClient implements InfrastructureExecutionPort {
  private readonly config: Required<ControlPlaneConfig> = {
    baseUrl: (process.env.NAIRACLOUD_API_URL ?? process.env.NAIRACLOUD_CONTROL_PLANE_URL ?? '').replace(/\/$/, ''),
    timeoutMs: Math.min(30_000, Math.max(1_000, Number(process.env.NAIRACLOUD_API_TIMEOUT_MS) || 8000)),
  };
  private readonly fetcher: typeof fetch = fetch;
  private supportsExecLogCursor = true;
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
    method: 'GET' | 'POST' | 'DELETE',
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
    // The platform verifier includes the query string in req.originalUrl.
    const timestamp = String(Date.now());
    const nonce = randomBytes(24).toString('hex');
    const bodyHash = createHash('sha256').update(body).digest('hex');
    const canonical = [this.serviceId, timestamp, nonce, method, target.pathname + target.search, bodyHash].join('\n');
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
    if (!response.ok) {
      throw new BadGatewayException(`Private NairaCloud infrastructure service returned HTTP ${response.status}.`, {
        cause: response.status,
      });
    }
    if (!responseText) return undefined as T;
    try { return this.unwrap<T>(JSON.parse(responseText)); }
    catch { throw new BadGatewayException('Private infrastructure service returned an invalid response.'); }
  }

  private async fetchRaw(
    method: 'GET' | 'POST' | 'DELETE' | 'HEAD',
    pathAndQuery: string,
    payload?: unknown,
    timeoutMs = this.config.timeoutMs,
  ): Promise<Response> {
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
    const canonical = [this.serviceId, timestamp, nonce, method, target.pathname + target.search, bodyHash].join('\n');
    const signature = createHmac('sha256', this.serviceSecret).update(canonical).digest('hex');
    let response: Response;
    try {
      response = await this.fetcher(target, {
        method,
        headers: {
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
    return response;
  }

  private unwrap<T>(response: any): T {
    return (response && typeof response === 'object' && 'data' in response
      ? response.data
      : response) as T;
  }

  /** Read the compute catalog through the private workspace-authenticated API. */
  async listPlans(workspaceId: string): Promise<NairaCloudPlan[]> {
    const organizationId = this.organizationIdForWorkspace(workspaceId);
    const path = `/internal/v1/platform/workspaces/${encodeURIComponent(workspaceId)}/organizations/${encodeURIComponent(organizationId)}/plans`;
    const data = await this.internalRequest<any>('GET', path);
    const plans = Array.isArray(data) ? data : Array.isArray(data?.items) ? data.items : [];
    return plans.map((plan: any) => ({
      ...plan,
      id: String(plan.id ?? plan._id ?? ''),
    })).filter((plan: NairaCloudPlan) => Boolean(plan.id));
  }

  /** Provision compute under the workspace's isolated service principal. */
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
      managedServices?: string[];
    },
    workspaceId: string,
  ): Promise<{ instance: NairaCloudInstance; credentials?: { username: string; password: string }; billing?: { principal: string; mode: string } }> {
    const organizationId = this.organizationIdForWorkspace(workspaceId);
    const path = `/internal/v1/platform/workspaces/${encodeURIComponent(workspaceId)}/organizations/${encodeURIComponent(organizationId)}/instances`;
    const data = await this.internalRequest<any>('POST', path, input, 30_000);
    return {
      instance: (data?.instance ?? data) as NairaCloudInstance,
      credentials: data?.credentials,
      billing: data?.billing,
    };
  }

  async listWorkspaceInstances(workspaceId: string): Promise<NairaCloudInstance[]> {
    const org = this.organizationIdForWorkspace(workspaceId);
    const path = `/internal/v1/platform/workspaces/${encodeURIComponent(workspaceId)}/organizations/${encodeURIComponent(org)}/instances`;
    const limit = 100;
    const instances: NairaCloudInstance[] = [];
    for (let page = 1; ; page += 1) {
      try {
        const { items } = await this.internalRequest<{ items: NairaCloudInstance[] }>('GET', `${path}?page=${page}&limit=${limit}`);
        instances.push(...items);
        if (items.length < limit) return instances;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const isNotFound = message.includes('404') || message.includes('NOT_FOUND') || message.includes('not found');
        if (isNotFound && page === 1) return instances;
        throw error;
      }
    }
  }

  async getInstance(id: string, workspaceId: string): Promise<NairaCloudInstance> {
    const organizationId = this.organizationIdForWorkspace(workspaceId);
    const path = `/internal/v1/platform/workspaces/${encodeURIComponent(workspaceId)}/organizations/${encodeURIComponent(organizationId)}/instances/${encodeURIComponent(id)}`;
    const data = await this.internalRequest<any>('GET', path);
    const instance: NairaCloudInstance = data?.instance ?? data;
    return {
      ...instance,
      nodeIp: instance.node?.ip ?? instance.nodeIp ?? null,
      nodeIpv6: instance.node?.ipv6 ?? instance.nodeIpv6 ?? null,
    };
  }

  async actionInstance(id: string, action: 'start' | 'stop' | 'restart', workspaceId: string): Promise<unknown> {
    const organizationId = this.organizationIdForWorkspace(workspaceId);
    const path = `/internal/v1/platform/workspaces/${encodeURIComponent(workspaceId)}/organizations/${encodeURIComponent(organizationId)}/instances/${encodeURIComponent(id)}/actions`;
    return this.internalRequest('POST', path, { action });
  }

  /**
   * Release an instance from its Deplogram project binding so another project
   * in the same workspace can deploy to it. The running release keeps serving
   * traffic until it is superseded.
   */
  async releaseInstance(id: string, workspaceId: string): Promise<unknown> {
    const organizationId = this.organizationIdForWorkspace(workspaceId);
    const path = `/internal/v1/platform/workspaces/${encodeURIComponent(workspaceId)}/organizations/${encodeURIComponent(organizationId)}/instances/${encodeURIComponent(id)}/release`;
    return this.internalRequest('POST', path, {});
  }

  async deleteInstance(id: string, workspaceId: string): Promise<unknown> {
    const organizationId = this.organizationIdForWorkspace(workspaceId);
    const path = `/internal/v1/platform/workspaces/${encodeURIComponent(workspaceId)}/organizations/${encodeURIComponent(organizationId)}/instances/${encodeURIComponent(id)}`;
    return this.internalRequest('DELETE', path);
  }

  /** Read the real NairaCloud agent samples for every instance in this workspace. */
  async getWorkspaceUsageSeries(
    workspaceId: string,
    range: '1h' | '24h' | '7d',
  ): Promise<{
    range: string;
    granularity: string;
    points: Array<{
      periodStart: string;
      instanceId: string;
      cpuPct: number;
      ramMb: number;
      diskGb: number;
      networkMb: number;
      samples: number;
    }>;
  }> {
    const organizationId = this.organizationIdForWorkspace(workspaceId);
    const path = `/internal/v1/platform/workspaces/${encodeURIComponent(workspaceId)}/organizations/${encodeURIComponent(organizationId)}/telemetry/usage/series?range=${encodeURIComponent(range)}`;
    return this.internalRequest('GET', path, undefined, 30_000);
  }

  /** Reconcile workspace compute usage against the platform wholesale billing principal. */
  async reconcileWorkspaceUsage(workspaceId: string): Promise<{
    workspaceId: string;
    billingPrincipalId: string;
    period: { start: string; asOf: string };
    totals: { instances: number; running: number; samples: number; estimatedMonthlyNgn: number };
    items: Array<{
      instanceId: string;
      status: string;
      planId: string;
      plan: string;
      unitPriceNgn: number;
      usage: {
        averageCpuPct: number;
        peakRamMb: number;
        peakDiskGb: number;
        latestNetworkMb: number;
        samples: number;
      };
    }>;
  }> {
    const organizationId = this.organizationIdForWorkspace(workspaceId);
    const path = `/internal/v1/platform/workspaces/${encodeURIComponent(workspaceId)}/organizations/${encodeURIComponent(organizationId)}/telemetry/usage`;
    return this.internalRequest('GET', path, undefined, 30_000);
  }

  async submitRelease(input: {
    deploymentId: string;
    instanceId: string;
    projectId: string;
    projectName?: string;
    artifactBase64: string;
    sha256: string;
    installCommand?: string | null;
    buildCommand?: string | null;
    outputDirectory?: string | null;
    rootDirectory?: string | null;
    stripTopLevel?: boolean;
    env?: Record<string, string>;
    startCommand: string;
    port: number;
    healthPath?: string;
    customDomains?: string[] | null;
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
    routeLabel?: string | null;
    url?: string | null;
    artifactSha256: string | null;
    status: string;
    isActive: boolean;
    error: string | null;
    events: Array<{ sequence: number; step: 'clone' | 'install' | 'build' | 'deploy' | 'runtime'; state: 'running' | 'succeeded' | 'failed' | 'skipped'; message: string; at: string }>;
  }> {
    const organizationId = this.organizationIdForWorkspace(workspaceId);
    const path = `/internal/v1/platform/workspaces/${encodeURIComponent(workspaceId)}/organizations/${encodeURIComponent(organizationId)}/releases/${encodeURIComponent(releaseId)}`;
    return this.internalRequest('GET', path);
  }

  async getArtifactStorage(workspaceId: string): Promise<{ bytes: number }> {
    const organizationId = this.organizationIdForWorkspace(workspaceId);
    const path = `/internal/v1/platform/workspaces/${encodeURIComponent(workspaceId)}/organizations/${encodeURIComponent(organizationId)}/storage/artifacts`;
    return this.internalRequest('GET', path);
  }

  async uploadClusterStorage(
    workspaceId: string,
    key: string,
    body: Buffer | string,
  ): Promise<{ stored: boolean; bytes: number }> {
    const organizationId = this.organizationIdForWorkspace(workspaceId);
    const path = `/internal/v1/platform/workspaces/${encodeURIComponent(workspaceId)}/organizations/${encodeURIComponent(organizationId)}/storage/uploads/${encodeURIComponent(key)}`;
    const payload = typeof body === 'string' ? body : Buffer.from(body).toString('base64');
    const response = await this.fetchRaw('POST', path, payload);
    if (!response.ok) {
      const text = await response.text().catch(() => '');
      throw new BadGatewayException(`Private NairaCloud infrastructure service returned HTTP ${response.status}. ${text}`);
    }
    return this.unwrap<{ stored: boolean; bytes: number }>(await response.json());
  }

  async downloadClusterStorage(
    workspaceId: string,
    key: string,
  ): Promise<Buffer> {
    const organizationId = this.organizationIdForWorkspace(workspaceId);
    const path = `/internal/v1/platform/workspaces/${encodeURIComponent(workspaceId)}/organizations/${encodeURIComponent(organizationId)}/storage/uploads/${encodeURIComponent(key)}`;
    const response = await this.fetchRaw('GET', path);
    if (!response.ok) {
      const text = await response.text().catch(() => '');
      throw new BadGatewayException(`Private NairaCloud infrastructure service returned HTTP ${response.status}. ${text}`);
    }
    return Buffer.from(await response.arrayBuffer());
  }

  async headClusterStorage(
    workspaceId: string,
    key: string,
  ): Promise<{ size: number; checksum: string | null } | undefined> {
    const organizationId = this.organizationIdForWorkspace(workspaceId);
    const path = `/internal/v1/platform/workspaces/${encodeURIComponent(workspaceId)}/organizations/${encodeURIComponent(organizationId)}/storage/uploads/${encodeURIComponent(key)}`;
    const response = await this.fetchRaw('HEAD', path);
    if (!response.ok) {
      if (response.status === 404) return undefined;
      const text = await response.text().catch(() => '');
      throw new BadGatewayException(`Private NairaCloud infrastructure service returned HTTP ${response.status}. ${text}`);
    }
    return this.unwrap<{ size: number; checksum: string | null }>(await response.json());
  }

  async deleteClusterStorage(
    workspaceId: string,
    key: string,
  ): Promise<void> {
    const organizationId = this.organizationIdForWorkspace(workspaceId);
    const path = `/internal/v1/platform/workspaces/${encodeURIComponent(workspaceId)}/organizations/${encodeURIComponent(organizationId)}/storage/uploads/${encodeURIComponent(key)}`;
    const response = await this.fetchRaw('DELETE', path);
    if (!response.ok && response.status !== 404) {
      const text = await response.text().catch(() => '');
      throw new BadGatewayException(`Private NairaCloud infrastructure service returned HTTP ${response.status}. ${text}`);
    }
  }

  async getWorkspaceEgress(workspaceId: string): Promise<{
    periodStart: string;
    bytes: number;
    measuredInstances: number;
    complete: boolean;
  }> {
    const organizationId = this.organizationIdForWorkspace(workspaceId);
    const path = `/internal/v1/platform/workspaces/${encodeURIComponent(workspaceId)}/organizations/${encodeURIComponent(organizationId)}/telemetry/egress`;
    return this.internalRequest('GET', path);
  }

  async status(): Promise<NairaCloudControlPlaneStatus> {
    const checkedAt = new Date().toISOString();
    if (!this.isInternalConfigured()) {
      return {
        configured: false,
        reachable: false,
        provisioningEnabled: false,
        checkedAt,
        message: 'The private NairaCloud API URL and Deplogram HMAC service credentials have not been configured.',
      };
    }
    try {
      const health = await this.internalRequest<{ ok: boolean; provisioningEnabled: boolean }>(
        'GET',
        '/internal/v1/platform/health',
      );
      return {
        configured: true,
        reachable: health?.ok === true,
        provisioningEnabled: health?.provisioningEnabled === true,
        checkedAt,
        message: health?.ok === true
          ? 'Private NairaCloud infrastructure API is reachable.'
          : 'Private NairaCloud infrastructure API returned an unhealthy status.',
      };
    } catch {
      return {
        configured: true,
        reachable: false,
        provisioningEnabled: false,
        checkedAt,
        message: 'Private NairaCloud infrastructure API is unreachable or rejected the HMAC service identity.',
      };
    }
  }

  async execInstanceStart(instanceId: string, command: string, workspaceId?: string): Promise<{ sessionId: string }> {
    if (!workspaceId) throw new ServiceUnavailableException('A workspace is required for remote execution.');
    const org = this.organizationIdForWorkspace(workspaceId);
    return this.internalRequest('POST', `/internal/v1/platform/workspaces/${encodeURIComponent(workspaceId)}/organizations/${encodeURIComponent(org)}/instances/${encodeURIComponent(instanceId)}/exec`, { command });
  }

  async execInstanceInput(sessionId: string, input: string, workspaceId?: string): Promise<void> {
    if (!workspaceId) throw new ServiceUnavailableException('A workspace is required for remote execution.');
    const org = this.organizationIdForWorkspace(workspaceId);
    await this.internalRequest('POST', `/internal/v1/platform/workspaces/${encodeURIComponent(workspaceId)}/organizations/${encodeURIComponent(org)}/exec/${encodeURIComponent(sessionId)}/input`, { input });
  }

  async execInstanceLogs(sessionId: string, after: number, workspaceId?: string): Promise<InstanceExecLogs> {
    if (!workspaceId) throw new ServiceUnavailableException('A workspace is required for remote execution.');
    const org = this.organizationIdForWorkspace(workspaceId);
    const path = `/internal/v1/platform/workspaces/${encodeURIComponent(workspaceId)}/organizations/${encodeURIComponent(org)}/exec/${encodeURIComponent(sessionId)}/logs`;
    const cursor = Math.max(0, Math.floor(after));
    if (cursor === 0) return this.internalRequest('GET', path);

    if (this.supportsExecLogCursor) {
      try {
        return await this.internalRequest('GET', `${path}?after=${cursor}`);
      } catch (error) {
        if (!(error instanceof BadGatewayException) || error.cause !== 401) throw error;
      }
    }

    // Older gateways accept the default unfiltered route under the same signature.
    const all = await this.internalRequest<InstanceExecLogs>('GET', path);
    this.supportsExecLogCursor = false;
    return { ...all, lines: all.lines.filter((line) => line.n > cursor) };
  }

  async execInstanceKill(sessionId: string, workspaceId?: string): Promise<void> {
    if (!workspaceId) throw new ServiceUnavailableException('A workspace is required for remote execution.');
    const org = this.organizationIdForWorkspace(workspaceId);
    await this.internalRequest('DELETE', `/internal/v1/platform/workspaces/${encodeURIComponent(workspaceId)}/organizations/${encodeURIComponent(org)}/exec/${encodeURIComponent(sessionId)}`);
  }
}
