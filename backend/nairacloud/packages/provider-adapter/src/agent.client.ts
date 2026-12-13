import axios, { AxiosInstance } from 'axios';
import { AppError } from '@nairacloud/common';
import { createHmac } from 'crypto';
import https from 'https';
import type { Agent } from 'https';
import type {
  ConsoleStream,
  ContainerInfo,
  FirewallRule,
  InstanceHealth,
  InstanceMetrics,
  InstanceSpec,
  NodeCapacity,
  ProviderInstanceRef,
} from './types';

export type AgentClientOptions = {
  hmacSecret: string;
  timeoutMs?: number;
  /** PEM of the (self-signed) CA the node agent's TLS cert is pinned to. */
  tlsCa?: string;
  /** Trust self-signed certificates without a pinned CA. */
  tlsSkipVerify?: boolean;
};

/**
 * Talks to the Go node agent over HTTP + HMAC.
 * Control plane never talks to Docker/libvirt directly.
 */
export class AgentClient {
  private readonly http: AxiosInstance;
  private readonly hmacSecret: string;

  constructor(
    private readonly baseUrl: string,
    opts: AgentClientOptions,
  ) {
    this.hmacSecret = opts.hmacSecret;
    const agentOpts: https.AgentOptions = {};
    if (opts.tlsCa) {
      agentOpts.ca = [opts.tlsCa];
      agentOpts.rejectUnauthorized = true;
    } else if (opts.tlsSkipVerify) {
      agentOpts.rejectUnauthorized = false;
    }
    const isHttps = baseUrl.trim().startsWith('https://');
    const adapter: Agent = isHttps ? new https.Agent(agentOpts) : (undefined as any);
    this.http = axios.create({
      baseURL: baseUrl.replace(/\/$/, ''),
      timeout: opts.timeoutMs ?? 30_000,
      ...(adapter ? { httpsAgent: adapter } : {}),
    });
  }

  async createInstance(spec: InstanceSpec): Promise<ProviderInstanceRef> {
    const { data } = await this.request('POST', '/agent/v1/instances', spec, 65 * 60_000);
    return data as ProviderInstanceRef;
  }

  async deleteInstance(ref: ProviderInstanceRef): Promise<void> {
    await this.request('DELETE', `/agent/v1/instances/${ref.instanceId}`);
  }

  async startInstance(ref: ProviderInstanceRef): Promise<void> {
    await this.request('POST', `/agent/v1/instances/${ref.instanceId}/start`);
  }

  async stopInstance(ref: ProviderInstanceRef): Promise<void> {
    await this.request('POST', `/agent/v1/instances/${ref.instanceId}/stop`);
  }

  async restartInstance(ref: ProviderInstanceRef): Promise<void> {
    await this.request('POST', `/agent/v1/instances/${ref.instanceId}/restart`);
  }

  async rebuildInstance(ref: ProviderInstanceRef, image: string): Promise<ProviderInstanceRef> {
    const capacity = await this.getNodeCapacity(ref.nodeId);
    if (capacity.workspaceStorageRecovery !== true) {
      throw new AppError('WORKSPACE_RECOVERY_UNAVAILABLE', 'The cluster node must be upgraded before rebuilding.', 503);
    }
    const { data } = await this.request('POST', `/agent/v1/instances/${ref.instanceId}/rebuild`, {
      image,
    }, 65 * 60_000);
    return data as ProviderInstanceRef;
  }

  /** Reset the instance's root password inside its container (break-glass recovery). */
  async setInstancePassword(ref: ProviderInstanceRef, password: string): Promise<void> {
    await this.request('POST', `/agent/v1/instances/${ref.instanceId}/password`, { password });
  }

  async getMetrics(ref: ProviderInstanceRef): Promise<InstanceMetrics> {
    const { data } = await this.request('GET', `/agent/v1/instances/${ref.instanceId}/metrics`);
    return {
      ...data,
      timestamp: new Date(data.timestamp ?? Date.now()),
    };
  }

  async getInstanceHealth(ref: ProviderInstanceRef): Promise<InstanceHealth> {
    const { data } = await this.request('GET', `/agent/v1/instances/${ref.instanceId}/health`);
    return data as InstanceHealth;
  }

  async getNodeCapacity(nodeId: string): Promise<NodeCapacity> {
    const { data } = await this.request('GET', '/agent/v1/capacity');
    return { ...data, nodeId };
  }

  async getConsole(ref: ProviderInstanceRef): Promise<ConsoleStream> {
    const { data } = await this.request('POST', `/agent/v1/instances/${ref.instanceId}/console`);
    return data as ConsoleStream;
  }

  /** Hot-publish a container port via host DNAT (no guest recreate). */
  async publishPort(
    ref: ProviderInstanceRef,
    body: { containerPort: number; protocol?: string },
  ): Promise<{ hostPort: number; containerPort: number }> {
    const { data } = await this.request(
      'POST',
      `/agent/v1/instances/${ref.instanceId}/ports`,
      body,
    );
    return data as { hostPort: number; containerPort: number };
  }

  async unpublishPort(ref: ProviderInstanceRef, hostPort: number): Promise<void> {
    await this.request('DELETE', `/agent/v1/instances/${ref.instanceId}/ports/${hostPort}`);
  }

  async setInstanceDomains(
    ref: ProviderInstanceRef,
    domains: string[],
    originPort?: number,
  ): Promise<void> {
    await this.request('PUT', `/agent/v1/instances/${ref.instanceId}/domains`, {
      domains,
      originPort: originPort || undefined,
    });
  }

  async setInstanceRoutes(
    ref: ProviderInstanceRef,
    routes: Array<{ label: string; originPort: number; hosts: string[] }>,
  ): Promise<void> {
    await this.request('PUT', `/agent/v1/instances/${ref.instanceId}/routes`, { routes });
  }

  async health(): Promise<{ ok: boolean; version?: string }> {
    const { data } = await this.request('GET', '/agent/v1/health');
    return data;
  }

  /**
   * Ask the agent to download, verify and swap in a new release of itself.
   * The agent replaces its own binary and re-execs in place after responding,
   * so running instances/containers are never touched.
   */
  async redeployAgent(payload: {
    version: string;
    releaseId: string;
    sha256: string;
    url?: string;
  }): Promise<{ ok: boolean; action?: string; version?: string }> {
    const { data } = await this.request('POST', '/agent/v1/redeploy', payload);
    return data as { ok: boolean; action?: string; version?: string };
  }

  /** Enumerate every container on the host, including pre-existing ones. */
  async listContainers(): Promise<ContainerInfo[]> {
    const { data } = await this.request('GET', '/agent/v1/containers');
    return (data?.containers ?? []) as ContainerInfo[];
  }

  /** Route a public IPv4 -> private IP on the node (routed plans only). */
  async routeIp(args: { instanceId: string; publicIp: string; privateIp: string }): Promise<void> {
    await this.request('POST', '/agent/v1/network/route', args);
  }

  /** Remove a previously programmed public->private route + its firewall chain. */
  async unrouteIp(args: { instanceId: string; publicIp: string }): Promise<void> {
    await this.request('POST', '/agent/v1/network/unroute', args);
  }

  /** (Re)apply a per-instance firewall policy keyed by public IP + instance. */
  async applyFirewall(args: {
    instanceId: string;
    publicIp: string;
    rules: FirewallRule[];
  }): Promise<void> {
    await this.request('POST', '/agent/v1/network/firewall-apply', args);
  }

  private async request(method: string, path: string, body?: unknown, timeout?: number) {
    const timestamp = Math.floor(Date.now() / 1000).toString();
    const payload = body ? JSON.stringify(body) : '';
    const signature = createHmac('sha256', this.hmacSecret)
      .update(`${timestamp}${method.toUpperCase()}${path}${payload}`)
      .digest('hex');
    return this.http.request({
      method,
      url: path,
      data: body,
      ...(timeout ? { timeout } : {}),
      headers: {
        'X-Timestamp': timestamp,
        'X-Signature': signature,
        'Content-Type': 'application/json',
      },
    });
  }
}
