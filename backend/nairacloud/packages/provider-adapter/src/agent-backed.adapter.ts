import type { ProviderAdapter } from './adapter.interface';
import { AgentClient } from './agent.client';
import type {
  ApplyFirewallArgs,
  ConsoleStream,
  ContainerInfo,
  InstanceHealth,
  InstanceMetrics,
  InstanceSpec,
  NodeCapacity,
  ProviderInstanceRef,
  RouteIpArgs,
  UnrouteIpArgs,
} from './types';

/**
 * Shared implementation: instance lifecycle is always the Go agent.
 * Provider-specific subclasses only override host-level ops (reboot host, etc.).
 */
export abstract class AgentBackedAdapter implements ProviderAdapter {
  abstract readonly provider: string;

  constructor(
    protected readonly agent: AgentClient,
    protected readonly hostApi?: HostApiClient,
  ) {}

  createInstance(spec: InstanceSpec): Promise<ProviderInstanceRef> {
    return this.agent.createInstance(spec);
  }
  deleteInstance(ref: ProviderInstanceRef): Promise<void> {
    return this.agent.deleteInstance(ref);
  }
  startInstance(ref: ProviderInstanceRef): Promise<void> {
    return this.agent.startInstance(ref);
  }
  stopInstance(ref: ProviderInstanceRef): Promise<void> {
    return this.agent.stopInstance(ref);
  }
  restartInstance(ref: ProviderInstanceRef): Promise<void> {
    return this.agent.restartInstance(ref);
  }
  rebuildInstance(ref: ProviderInstanceRef, image: string): Promise<ProviderInstanceRef> {
    return this.agent.rebuildInstance(ref, image);
  }
  setInstancePassword(ref: ProviderInstanceRef, password: string): Promise<void> {
    return this.agent.setInstancePassword(ref, password);
  }
  getMetrics(ref: ProviderInstanceRef): Promise<InstanceMetrics> {
    return this.agent.getMetrics(ref);
  }
  getInstanceHealth(ref: ProviderInstanceRef): Promise<InstanceHealth> {
    return this.agent.getInstanceHealth(ref);
  }
  getNodeCapacity(nodeId: string): Promise<NodeCapacity> {
    return this.agent.getNodeCapacity(nodeId);
  }
  getConsole(ref: ProviderInstanceRef): Promise<ConsoleStream> {
    return this.agent.getConsole(ref);
  }
  publishPort(
    ref: ProviderInstanceRef,
    body: { containerPort: number; protocol?: string },
  ): Promise<{ hostPort: number; containerPort: number }> {
    return this.agent.publishPort(ref, body);
  }
  unpublishPort(ref: ProviderInstanceRef, hostPort: number): Promise<void> {
    return this.agent.unpublishPort(ref, hostPort);
  }
  setInstanceDomains(
    ref: ProviderInstanceRef,
    domains: string[],
    originPort?: number,
  ): Promise<void> {
    return this.agent.setInstanceDomains(ref, domains, originPort);
  }
  setInstanceRoutes(
    ref: ProviderInstanceRef,
    routes: Array<{ label: string; originPort: number; hosts: string[] }>,
  ): Promise<void> {
    return this.agent.setInstanceRoutes(ref, routes);
  }
  listContainers(): Promise<ContainerInfo[]> {
    return this.agent.listContainers();
  }
  routeIp(args: RouteIpArgs): Promise<void> {
    return this.agent.routeIp({
      instanceId: args.instanceId,
      publicIp: args.publicIp,
      privateIp: args.privateIp,
    });
  }
  unrouteIp(args: UnrouteIpArgs): Promise<void> {
    return this.agent.unrouteIp({ instanceId: args.instanceId, publicIp: args.publicIp });
  }
  applyFirewall(args: ApplyFirewallArgs): Promise<void> {
    return this.agent.applyFirewall({
      instanceId: args.instanceId,
      publicIp: args.publicIp,
      rules: args.rules,
    });
  }
  redeployAgent(payload: {
    version: string;
    releaseId: string;
    sha256: string;
    url?: string;
  }): Promise<{ ok: boolean; action?: string; version?: string }> {
    return this.agent.redeployAgent(payload);
  }

  /** Host-level. Default no-op; provider adapters override. */
  async rebootHost(): Promise<void> {
    if (this.hostApi) await this.hostApi.reboot();
  }
}

export interface HostApiClient {
  reboot(): Promise<void>;
  resize?(cpu: number, ramMb: number): Promise<void>;
}
