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
 * ProviderAdapter is the only surface the control plane talks to for compute.
 * A future KVM/libvirt adapter implements this same interface; Nest modules
 * (ProvisioningService, InstancesService, SchedulerService) never import a
 * concrete runtime.
 */
export interface ProviderAdapter {
  readonly provider: string;

  createInstance(spec: InstanceSpec): Promise<ProviderInstanceRef>;
  deleteInstance(ref: ProviderInstanceRef): Promise<void>;
  startInstance(ref: ProviderInstanceRef): Promise<void>;
  stopInstance(ref: ProviderInstanceRef): Promise<void>;
  restartInstance(ref: ProviderInstanceRef): Promise<void>;
  rebuildInstance(ref: ProviderInstanceRef, image: string): Promise<ProviderInstanceRef>;
  /** Reset the instance's root password (used by the cluster-access recovery flow). */
  setInstancePassword(ref: ProviderInstanceRef, password: string): Promise<void>;
  getMetrics(ref: ProviderInstanceRef): Promise<InstanceMetrics>;
  getInstanceHealth(ref: ProviderInstanceRef): Promise<InstanceHealth>;
  getNodeCapacity(nodeId: string): Promise<NodeCapacity>;
  listContainers(): Promise<ContainerInfo[]>;
  getConsole(ref: ProviderInstanceRef): Promise<ConsoleStream>;
  /** Hot-publish containerPort on the node IP (DNAT). */
  publishPort(
    ref: ProviderInstanceRef,
    body: { containerPort: number; protocol?: string },
  ): Promise<{ hostPort: number; containerPort: number }>;
  unpublishPort(ref: ProviderInstanceRef, hostPort: number): Promise<void>;
  setInstanceDomains(
    ref: ProviderInstanceRef,
    domains: string[],
    originPort?: number,
  ): Promise<void>;
  setInstanceRoutes?(
    ref: ProviderInstanceRef,
    routes: Array<{ label: string; originPort: number; hosts: string[] }>,
  ): Promise<void>;

  /**
   * Roll the node agent forward to a new release. The agent downloads,
   * verifies and binary-swaps itself in place, so running instances are
   * untouched (zero instance downtime, host control-plane blip only).
   */
  redeployAgent(payload: {
    version: string;
    releaseId: string;
    sha256: string;
    url?: string;
  }): Promise<{ ok: boolean; action?: string; version?: string }>;

  /** Routed-networking ops, only meaningful for `routed` plans. */
  routeIp(args: RouteIpArgs): Promise<void>;
  unrouteIp(args: UnrouteIpArgs): Promise<void>;
  applyFirewall(args: ApplyFirewallArgs): Promise<void>;
}

export const PROVIDER_ADAPTER_FACTORY = Symbol('PROVIDER_ADAPTER_FACTORY');

export type ProviderAdapterFactory = (provider: string) => ProviderAdapter;
