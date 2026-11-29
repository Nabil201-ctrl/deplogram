/**
 * ProviderAdapter — the only interface the control plane uses to talk to
 * compute nodes. A future runtime (KVM/libvirt) implements this identical
 * interface; the control plane never imports a concrete runtime.
 *
 * Mirrors `backend/packages/provider-adapter/src/adapter.interface.ts`.
 */

import type { Instance, RuntimeRef } from './instance';
import type { FirewallRule, IPv4 } from './network';

/** A tracked operation the control plane requests on a compute node. */
export type InstanceOperation =
  | 'create'
  | 'delete'
  | 'start'
  | 'stop'
  | 'restart'
  | 'rebuild'
  | 'route_ip'
  | 'unroute_ip'
  | 'update_firewall';

export type InstanceMetrics = {
  cpuPct: number;
  ramMb: number;
  diskGb: number;
  networkMb: number;
  timestamp: string;
};

export type InstanceHealth = {
  status: 'healthy' | 'degraded' | 'down';
  running: boolean;
  runtimeAvailable: boolean;
  message?: string;
};

/**
 * Routed-networking operations: the node routes a public IPv4 to an instance's
 * private IP and applies a per-instance firewall. The control plane (via IPAM)
 * decides which node owns which IP; the node only programs routing for IPs it
 * owns. This keeps customers isolated at the network layer.
 */
export interface NetworkOps {
  /** Route `publicIp` -> `privateIp` on the node (proxy_arp / policy route). */
  routeIp(args: {
    nodeId: string;
    instanceId: string;
    publicIp: IPv4;
    privateIp: string;
  }): Promise<void>;
  /** Remove a previously programmed route. */
  unrouteIp(args: { nodeId: string; instanceId: string; publicIp: IPv4 }): Promise<void>;
  /** (Re)apply the instance firewall policy. */
  applyFirewall(args: {
    nodeId: string;
    instanceId: string;
    publicIp: IPv4;
    rules: FirewallRule[];
  }): Promise<void>;
}

export interface ProviderAdapter extends NetworkOps {
  /** Create the runtime for an instance on this node's behalf. */
  createInstance(instance: Instance): Promise<RuntimeRef>;
  /** Tear down the runtime for an instance. */
  deleteInstance(instance: Instance): Promise<void>;
  startInstance(instance: Instance): Promise<void>;
  stopInstance(instance: Instance): Promise<void>;
  restartInstance(instance: Instance): Promise<void>;
  /** Recreate the runtime from a new image; preserve storage + network identity. */
  rebuildInstance(instance: Instance, image: string): Promise<RuntimeRef>;

  getMetrics(instance: Instance): Promise<InstanceMetrics>;
  getInstanceHealth(instance: Instance): Promise<InstanceHealth>;

  getNodeCapacity(nodeId: string): Promise<{ cpu: number; ramMb: number; storageGb: number }>;
}
