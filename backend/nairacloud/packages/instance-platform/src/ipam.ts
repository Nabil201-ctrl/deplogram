/**
 * IP Address Management (IPAM) — layer: networking.
 *
 * Public IPv4 addresses are a scarce resource. The platform owns a pool,
 * allocates a free address when a basic instance requests one, routes it to
 * the chosen compute node, and releases it back when the instance is deleted.
 *
 * An IP is `reserved` for an instance while it's being provisioned and becomes
 * `allocated` once the node is routing it. The control plane, not the node,
 * is the source of truth for who owns which address.
 */

import type { IPv4 } from './network';

export type IpStatus = 'free' | 'reserved' | 'allocated';

export interface IpAllocation {
  /** The address itself. */
  ip: IPv4;
  /** Node this address is routed to (empty when free). */
  nodeId: string;
  /** Instance this address is bound to (undefined when free/reserved-without-ownership). */
  instanceId?: string;
  status: IpStatus;
}

export interface IpPool {
  /** Pool CIDR, e.g. 185.0.0.0/28. */
  cidr: string;
  /** Gateway / node-address IP (e.g. 185.x.x.10). */
  gatewayIp: IPv4;
  /** Every tracked address in this pool. */
  allocations: Map<IPv4, IpAllocation>;
}

export interface IpAssignment {
  ip: IPv4;
  nodeId: string;
}

export interface IPAM {
  createPool(cidr: string, gatewayIp: IPv4): Promise<IpPool>;
  /**
   * Reserve a free public IP for an instance on `nodeId`. Throws if no address
   * is available. The IP is marked `reserved`; the node that will route it is
   * recorded so routing can be programmed atomically.
   */
  allocate(instanceId: string, nodeId: string): Promise<IpAssignment>;
  /** Mark a previously allocated/reserved IP free again. */
  release(ip: IPv4): Promise<void>;
  /** The node that currently routes an IP (for re-routing on migration). */
  ownerOf(ip: IPv4): Promise<string | undefined>;
  /** Current state of an address. */
  statusOf(ip: IPv4): Promise<IpStatus | 'unknown'>;
}

function parseIPv4(s: string): number[] | null {
  const parts = s.split('.').map((p) => parseInt(p, 10));
  if (parts.length !== 4 || parts.some((p) => Number.isNaN(p) || p < 0 || p > 255)) return null;
  return parts;
}

/** Minimal in-memory IPAM — the control-plane source of truth for a pool. */
export class InMemoryIpam implements IPAM {
  private pools: Map<string, IpPool> = new Map();

  createPool(cidr: string, gatewayIp: IPv4): Promise<IpPool> {
    const pool: IpPool = { cidr, gatewayIp, allocations: new Map() };
    // Enumerate every host address in the CIDR (IPv4 only).
    const base = parseIPv4(cidr.split('/')[0]);
    const bits = parseInt(cidr.split('/')[1], 10);
    if (base && !Number.isNaN(bits)) {
      const hostBits = 32 - bits;
      const count = 1 << Math.max(0, Math.min(hostBits, 16));
      const first = (base[0] << 24) | (base[1] << 16) | (base[2] << 8) | base[3];
      const last = first + count - 1;
      for (let i = 0; i < count; i++) {
        const addr = first + i;
        const ip = [
          (addr >>> 24) & 0xff,
          (addr >>> 16) & 0xff,
          (addr >>> 8) & 0xff,
          addr & 0xff,
        ].join('.');
        // Skip the network address, the broadcast address, and the gateway
        // (the node's own address). Only host addresses are pooled.
        if (i === 0 || addr === last || ip === gatewayIp) continue;
        pool.allocations.set(ip, { ip, nodeId: '', status: 'free' });
      }
    }
    this.pools.set(cidr, pool);
    return Promise.resolve(pool);
  }

  private allPools(): IpPool[] {
    return [...this.pools.values()];
  }

  async allocate(instanceId: string, nodeId: string): Promise<IpAssignment> {
    for (const pool of this.allPools()) {
      for (const [ip, alloc] of pool.allocations) {
        if (alloc.status === 'free') {
          alloc.status = 'reserved';
          alloc.instanceId = instanceId;
          alloc.nodeId = nodeId;
          return { ip, nodeId };
        }
      }
    }
    throw new IpamError('NO_FREE_IP', 'No free public IPv4 addresses in the pool');
  }

  async release(ip: IPv4): Promise<void> {
    for (const pool of this.allPools()) {
      const alloc = pool.allocations.get(ip);
      if (alloc) {
        alloc.status = 'free';
        alloc.instanceId = undefined;
        alloc.nodeId = '';
        return;
      }
    }
    throw new IpamError('UNKNOWN_IP', `IP ${ip} is not part of any known pool`);
  }

  async ownerOf(ip: IPv4): Promise<string | undefined> {
    for (const pool of this.allPools()) {
      const alloc = pool.allocations.get(ip);
      if (alloc && alloc.status !== 'free') return alloc.nodeId;
    }
    return undefined;
  }

  async statusOf(ip: IPv4): Promise<IpStatus | 'unknown'> {
    for (const pool of this.allPools()) {
      const alloc = pool.allocations.get(ip);
      if (alloc) return alloc.status;
    }
    return 'unknown';
  }
}

export class IpamError extends Error {
  public readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
    this.name = 'IpamError';
  }
}
