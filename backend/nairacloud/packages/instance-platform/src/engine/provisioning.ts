/**
 * ProvisioningEngine — orchestrates the routed-networking instance lifecycle
 * with rollback-on-failure. Ported from
 * `backend/packages/domain/src/provisioning/provisioning.service.ts`, extended
 * for routed IPs and per-instance firewalls.
 *
 * Provision flow: select node → reserve capacity → (allocate public IP) →
 * create runtime → route IP → apply firewall → publish identity.
 * Every step rolls back on failure.
 */

import type { Instance, InstanceStatus, ResourceAsk, RuntimeRef } from '..';
import type { IPv4, FirewallRule } from '../network';
import type { IPAM } from '../ipam';
import type { ProviderAdapter } from '../adapter';
import type { InstanceScheduler } from './scheduler';
import type { ComputeNode, ScheduleResult } from '../scheduler';

/** Persistence boundary for instance state. The control plane owns the DB. */
export interface InstanceStore {
  /** Re-load the declared instance + plan context for a provision action. */
  loadProvisionContext(id: string): Promise<ProvisionContext | null>;
  assignToNode(instanceId: string, nodeId: string): Promise<void>;
  setNetworking(instanceId: string, net: SetNetworkingArgs): Promise<void>;
  setStatus(instanceId: string, status: InstanceStatus, message?: string): Promise<void>;
  clearError(instanceId: string): Promise<void>;
  /** Persisted plan-derived network identity (routes/domains bound to the instance). */
  getOwnedIps(instanceId: string): Promise<IPv4[]>;
  releaseOwnedIp(instanceId: string, ip: IPv4): Promise<void>;
}

/** The declared instance context the control plane stores for a provision action. */
export type ProvisionContext = Instance & {
  ask: ResourceAsk;
  image: string;
  paymentOk: boolean;
  partnerBuild: boolean;
};

/** Network identity to persist after the runtime reports its private IP. */
export type SetNetworkingArgs = {
  publicIp?: IPv4;
  privateIp: string | null;
  sshPort: number | null;
  portMappings: RuntimeRef['ports'];
};

/** Events surfaced to the customer / realtime layer during a job. */
export interface ProgressListener {
  progress(instanceId: string, step: string): Promise<void> | void;
  status(instanceId: string, status: InstanceStatus): Promise<void> | void;
  error(instanceId: string, message: string): Promise<void> | void;
}

export interface AdapterLookup {
  /** Resolve the runtime adapter for the node an instance is placed on. */
  forNode(nodeId: string): Promise<ProviderAdapter>;
  /** The node's management metadata (used to report host identity in MOTD). */
  nodeMeta(nodeId: string): Promise<{ ip?: string; name?: string } | null>;
}

export class ProvisioningError extends Error {
  public readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
    this.name = 'ProvisioningError';
  }
}

/** Default, no-op progress listener. */
const noopListener: ProgressListener = {
  progress() {},
  status() {},
  error() {},
};

export class ProvisioningEngine {
  constructor(
    readonly scheduler: InstanceScheduler,
    readonly store: InstanceStore,
    readonly adapters: AdapterLookup,
    readonly ipam: IPAM,
    readonly listener: ProgressListener = noopListener,
  ) {}

  private get progress(): ProgressListener {
    return Object.assign({}, noopListener, this.listener);
  }

  /** Port of ProvisioningService.provision, extended for routed networking. */
  async provision(instanceId: string): Promise<void> {
    const ctx = await this.store.loadProvisionContext(instanceId);
    if (!ctx) throw new ProvisioningError('NOT_FOUND', 'Instance not found');

    await this.progress.progress(instanceId, 'scheduling');
    const selected = await this.scheduler.selectNode(ctx.ask);
    if (!selected.ok) {
      await this.store.setStatus(instanceId, 'WAITLISTED', 'NO_CAPACITY');
      await this.progress.status(instanceId, 'WAITLISTED');
      return;
    }

    await this.progress.progress(instanceId, 'reserving-capacity');
    const reserved = await this.scheduler.reserve(selected.node.id, ctx.ask);
    if (!reserved) {
      throw new ProvisioningError('NO_CAPACITY', 'Lost reservation race; retry');
    }

    let publicIp: IPv4 | undefined;
    try {
      await this.store.assignToNode(instanceId, selected.node.id);
      await this.store.setStatus(instanceId, 'PROVISIONING');
      await this.progress.progress(instanceId, 'creating-runtime');

      const adapter = await this.adapters.forNode(selected.node.id);
      const meta = await this.adapters.nodeMeta(selected.node.id);

      // Routed networking: allocate a public IP for routed-mode instances
      // BEFORE creating the runtime, so identity is stable across rebuild.
      if (ctx.resources.networkMode === 'routed') {
        publicIp = (await this.ipam.allocate(instanceId, selected.node.id)).ip;
      }

      const spec: Instance = {
        ...ctx,
        nodeId: selected.node.id,
        nodePublicIp: meta?.ip,
        nodeName: meta?.name,
      };
      const ref = await adapter.createInstance(spec);

      // Route the public IP -> private IP and apply the firewall (routed only).
      if (publicIp && ref.privateIp) {
        await this.progress.progress(instanceId, 'routing-ip');
        await adapter.routeIp({
          nodeId: selected.node.id,
          instanceId,
          publicIp,
          privateIp: ref.privateIp,
        });
        await adapter.applyFirewall({
          nodeId: selected.node.id,
          instanceId,
          publicIp,
          rules: ctx.network.firewall ?? [],
        });
      }

      await this.store.setNetworking(instanceId, {
        publicIp,
        privateIp: ref.privateIp,
        sshPort: ref.sshPort,
        portMappings: ref.ports,
      });
      await this.store.setStatus(instanceId, 'RUNNING');
      await this.store.clearError(instanceId);
      await this.progress.status(instanceId, 'RUNNING');
      await this.progress.progress(instanceId, 'running');
    } catch (err: any) {
      await this.rollback(selected.node, instanceId, ctx.ask, publicIp);
      await this.store.setStatus(
        instanceId,
        'ERROR',
        err instanceof Error ? err.message : String(err),
      );
      await this.progress.error(instanceId, err?.message ?? 'Provisioning failed');
      await this.progress.status(instanceId, 'ERROR');
      throw err;
    }
  }

  /** destroy: unroute IP, release IP, delete runtime, release capacity. */
  async destroy(instanceId: string): Promise<void> {
    const ctx = await this.store.loadProvisionContext(instanceId);
    if (!ctx || !ctx.nodeId) return;

    const adapter = await this.adapters.forNode(ctx.nodeId);
    const ownedIps = await this.store.getOwnedIps(instanceId);

    // Clean network identity first, before tearing down the runtime.
    for (const ip of ownedIps) {
      try {
        await adapter.unrouteIp({
          nodeId: ctx.nodeId,
          instanceId,
          publicIp: ip,
        });
      } catch (err: any) {
        this.listener.error(instanceId, `unroute ${ip}: ${err?.message ?? err}`);
      }
      try {
        await this.ipam.release(ip);
        await this.store.releaseOwnedIp(instanceId, ip);
      } catch {
        /* best-effort release; IPAM records it */
      }
    }

    try {
      await adapter.deleteInstance(ctx as Instance);
    } catch (err: any) {
      this.listener.error(instanceId, `deleteInstance: ${err?.message ?? err}`);
    }

    await this.scheduler.release(ctx.nodeId, ctx.ask);
    await this.store.setStatus(instanceId, 'DELETED');
    await this.progress.status(instanceId, 'DELETED');
  }

  /** rebuild: preserve public IP + private netns; recreate runtime + re-route. */
  async rebuild(instanceId: string, image: string): Promise<void> {
    const ctx = await this.store.loadProvisionContext(instanceId);
    if (!ctx || !ctx.nodeId) {
      throw new ProvisioningError('NOT_PROVISIONED', 'Instance is not provisioned');
    }
    const adapter = await this.adapters.forNode(ctx.nodeId);
    await this.store.setStatus(instanceId, 'REBUILDING');
    await this.progress.status(instanceId, 'REBUILDING');

    const ref = await adapter.rebuildInstance({ ...ctx, nodeId: ctx.nodeId } as Instance, image);

    // Re-bind the existing routed public IP to the new private IP.
    const ownedIps = await this.store.getOwnedIps(instanceId);
    for (const ip of ownedIps) {
      if (ref.privateIp) {
        await adapter.routeIp({
          nodeId: ctx.nodeId,
          instanceId,
          publicIp: ip,
          privateIp: ref.privateIp,
        });
        await adapter.applyFirewall({
          nodeId: ctx.nodeId,
          instanceId,
          publicIp: ip,
          rules: ctx.network.firewall ?? [],
        });
      }
    }

    await this.store.setNetworking(instanceId, {
      publicIp: ownedIps[0],
      privateIp: ref.privateIp,
      sshPort: ref.sshPort,
      portMappings: ref.ports,
    });
    await this.store.setStatus(instanceId, 'RUNNING');
    await this.progress.status(instanceId, 'RUNNING');
  }

  private async rollback(
    node: ComputeNode,
    instanceId: string,
    ask: ResourceAsk,
    publicIp?: IPv4,
  ): Promise<void> {
    await this.scheduler.release(node.id, ask);
    if (publicIp) {
      try {
        await this.ipam.release(publicIp);
      } catch {
        /* best-effort */
      }
    }
  }

  async sweepWaitlist(list: Instance[]): Promise<{ fulfilled: number }> {
    let fulfilled = 0;
    for (const inst of list) {
      try {
        await this.provision(inst.id);
        const after = await this.store.loadProvisionContext(inst.id);
        if (after?.status === 'RUNNING') fulfilled++;
      } catch (err: any) {
        this.listener.error(inst.id, `waitlist: ${err?.message ?? err}`);
      }
    }
    return { fulfilled };
  }
}
