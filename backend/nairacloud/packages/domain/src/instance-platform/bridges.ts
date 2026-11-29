/**
 * Instance-platform bridges: adapt the generic engine interfaces
 * (`@nairacloud/instance-platform`) onto NairaCloud's concrete Backend
 * persistence (Mongoose models) and compute (provider-adapter `AdapterRegistry`).
 *
 * These are injectable, dependency-inverted bridges so the engine can run
 * inside the Nest control plane. They are ADDITIVE: nothing in the live
 * provisioning path calls them yet — see `InstancePlatformService` for the
 * opt-in entry point.
 */

import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AppError, aes256GcmDecrypt } from '@nairacloud/common';
import {
  AuditLogModel,
  InstanceModel,
  IpAllocationModel,
  NodeModel,
  PlanModel,
} from '@nairacloud/mongoose';
import { AdapterRegistry } from '@nairacloud/provider-adapter';
import type {
  InstanceSpec,
  InstanceMetrics as BackendMetrics,
  InstanceHealth as BackendHealth,
  NodeCapacity,
  ProviderAdapter as BackendAdapter,
  ProviderInstanceRef,
} from '@nairacloud/provider-adapter';
import {
  InstanceScheduler,
  ProvisioningEngine,
  SecureProvisioningEngine,
  type AdapterLookup,
  type AuditEvent,
  type AuditLog,
  type CapacityStore,
  type ComputeNode,
  type Instance as EngineInstance,
  type InstanceCleanUp,
  type InstanceStatus,
  type InstanceStore,
  type IPAM,
  type IPv4,
  type NetworkOps,
  type ProviderAdapter as EngineAdapter,
  type ProvisionContext,
  type ResourceAsk,
  type Role,
  type RuntimeRef,
  type SetNetworkingArgs,
} from '@nairacloud/instance-platform';

type NodeDoc = {
  _id: string;
  name?: string;
  provider?: string;
  region?: string;
  ip?: string;
  agentUrl?: string;
  agentHmacSecret?: string;
  totalCpu?: number;
  totalRamMb?: number;
  totalStorageGb?: number;
  reservedCpu?: number;
  reservedRamMb?: number;
  reservedStorageGb?: number;
  allocatedCpu?: number;
  allocatedRamMb?: number;
  allocatedStorageGb?: number;
};
type PlanDoc = {
  _id: string;
  cpu?: number;
  ramMb?: number;
  storageGb?: number;
  capSet?: string;
  networkMode?: string;
};
type InstanceDoc = {
  _id: string;
  userId?: string;
  organizationId?: string;
  planId?: string;
  nodeId?: string;
  hostname?: string;
  ip?: string;
  sshPort?: number;
  portMappings?: Array<{ hostPort: number; containerPort: number }>;
  image?: string;
  providerRef?: string;
  status?: string;
  errorMessage?: string;
  partnerBuild?: boolean;
};

/** Engine `Instance & { ask, image, paymentOk, partnerBuild }` — the persisted context. */
type LoadContext = ProvisionContext;

/* ----------------------------------------------------------------------- *
 * ProviderAdapter bridge: engine Instance → Backend InstanceSpec + RPC
 *----------------------------------------------------------------------- */

export class ProviderAdapterBridge implements EngineAdapter {
  constructor(private readonly backend: BackendAdapter) {}

  /** Translate the engine's Instance into the Backend's provider InstanceSpec. */
  createSpec(instance: EngineInstance): InstanceSpec {
    return {
      instanceId: instance.id,
      hostname: instance.hostname,
      image: instance.image ?? '',
      cpu: instance.resources.cpu,
      ramMb: instance.resources.ramMb,
      storageGb: instance.resources.storageGb,
      sshPublicKey: '',
      rootPassword: undefined,
      nodeId: instance.nodeId ?? '',
      capSet: instance.resources.capSet,
      nodePublicIp: instance.nodePublicIp,
      nodeName: instance.nodeName,
      portMappings: instance.portMappings?.map((p) => ({
        hostPort: p.hostPort,
        containerPort: p.containerPort,
      })),
      metadata: { networkMode: instance.resources.networkMode, planId: instance.planId },
    };
  }

  async createInstance(instance: EngineInstance): Promise<RuntimeRef> {
    return this.toRuntimeRef(
      await this.backend.createInstance(this.createSpec(instance)),
      instance,
    );
  }
  async deleteInstance(instance: EngineInstance): Promise<void> {
    await this.backend.deleteInstance(this.toRef(instance));
  }
  async startInstance(instance: EngineInstance): Promise<void> {
    await this.backend.startInstance(this.toRef(instance));
  }
  async stopInstance(instance: EngineInstance): Promise<void> {
    await this.backend.stopInstance(this.toRef(instance));
  }
  async restartInstance(instance: EngineInstance): Promise<void> {
    await this.backend.restartInstance(this.toRef(instance));
  }
  async rebuildInstance(instance: EngineInstance, image: string): Promise<RuntimeRef> {
    return this.toRuntimeRef(
      await this.backend.rebuildInstance(this.toRef(instance), image),
      instance,
    );
  }
  async getMetrics(instance: EngineInstance) {
    const m: BackendMetrics = await this.backend.getMetrics(this.toRef(instance));
    return {
      cpuPct: m.cpuPct,
      ramMb: m.ramMb,
      diskGb: m.diskGb,
      networkMb: m.networkMb,
      timestamp: m.timestamp.toISOString(),
    };
  }
  async getInstanceHealth(instance: EngineInstance) {
    const h: BackendHealth = await this.backend.getInstanceHealth(this.toRef(instance));
    return {
      status: h.status as 'healthy' | 'degraded' | 'down',
      running: h.running,
      runtimeAvailable: h.dockerAvailable,
      message: h.message,
    };
  }
  async getNodeCapacity(nodeId: string) {
    const c: NodeCapacity = await this.backend.getNodeCapacity(nodeId);
    return { cpu: c.totalCpu, ramMb: c.totalRamMb, storageGb: c.totalStorageGb };
  }

  /* Routed-networking ops delegate to the Go node agent's network RPCs.
   * The bridge forwards the full arg set (nodeId/instanceId are control-plane
   * keys; instanceId also scopes the agent's per-instance iptables chain). */
  async routeIp(args: Parameters<NonNullable<NetworkOps['routeIp']>>[0]): Promise<void> {
    await this.backend.routeIp(args);
  }
  async unrouteIp(args: Parameters<NonNullable<NetworkOps['unrouteIp']>>[0]): Promise<void> {
    await this.backend.unrouteIp(args);
  }
  async applyFirewall(
    args: Parameters<NonNullable<NetworkOps['applyFirewall']>>[0],
  ): Promise<void> {
    await this.backend.applyFirewall(args);
  }

  private toRef(instance: EngineInstance): ProviderInstanceRef {
    return {
      instanceId: instance.id,
      nodeId: instance.nodeId ?? '',
      provider: instance.providerRef ?? 'nairicloud',
      externalId: instance.providerRef ?? '',
    };
  }
  private toRuntimeRef(ref: ProviderInstanceRef, instance: EngineInstance): RuntimeRef {
    return {
      externalId: ref.externalId,
      privateIp: ref.ip ?? null,
      publicIp: instance.network.publicIp ?? null,
      sshPort: ref.sshPort ?? 22,
      ports:
        ref.portMappings?.map((p) => ({
          hostPort: p.hostPort,
          containerPort: p.containerPort,
          protocol: 'tcp' as const,
          purpose: 'app' as const,
        })) ?? [],
    };
  }
}

/* ----------------------------------------------------------------------- *
 * InstanceStore: Mongoose-backed view of an Instance + plan context
 *----------------------------------------------------------------------- */

export class MongooseInstanceStore implements InstanceStore {
  async loadProvisionContext(id: string): Promise<LoadContext | null> {
    const inst = (await InstanceModel.findOne({ _id: id, deletedAt: null })
      .lean()
      .exec()) as InstanceDoc | null;
    if (!inst) return null;
    const plan = (await PlanModel.findOne({ _id: inst.planId }).lean().exec()) as PlanDoc | null;
    const capSet =
      ((plan?.capSet ?? 'minimal') as EngineInstance['resources']['capSet']) ?? 'minimal';
    const networkMode =
      ((plan?.networkMode ?? 'shared') as EngineInstance['resources']['networkMode']) ?? 'shared';
    const resources = {
      cpu: plan?.cpu ?? 0,
      ramMb: plan?.ramMb ?? 0,
      storageGb: plan?.storageGb ?? 0,
      capSet,
      networkMode,
    };
    return {
      id: inst._id,
      hostname: inst.hostname ?? inst._id,
      ownerId: inst.userId ?? '',
      organizationId: inst.organizationId,
      planId: inst.planId ?? '',
      status: inst.status as InstanceStatus,
      nodeId: inst.nodeId,
      providerRef: inst.providerRef,
      // nodePublicIp/nodeName come from the host node (loaded in the factory),
      // not the instance row; left undefined here.
      image: inst.image ?? 'ubuntu-22.04',
      portMappings: inst.portMappings?.map((p) => ({
        hostPort: p.hostPort,
        containerPort: p.containerPort,
        protocol: 'tcp' as const,
        purpose: 'ssh' as const,
      })),
      resources,
      storage: { volumeId: `vol_${inst._id}`, sizeGb: resources.storageGb, retention: 'retain' },
      network: {
        networkId: `net_${inst.nodeId ?? 'unknown'}`,
        // Backend schema has no private IP column; routed mode requires it.
        privateIp: '',
        publicIp: inst.ip as IPv4 | undefined,
        firewall: [],
      },
      ask: { cpu: resources.cpu, ramMb: resources.ramMb, storageGb: resources.storageGb },
      paymentOk: !!inst.partnerBuild,
      partnerBuild: !!inst.partnerBuild,
    } as LoadContext;
  }

  assignToNode(instanceId: string, nodeId: string): Promise<void> {
    return InstanceModel.updateOne(
      { _id: instanceId },
      { $set: { nodeId } },
    ).exec() as unknown as Promise<void>;
  }

  async setNetworking(instanceId: string, net: SetNetworkingArgs): Promise<void> {
    const patch: Record<string, unknown> = {
      ip: net.publicIp ?? null,
      sshPort: net.sshPort ?? null,
      portMappings: (net.portMappings ?? []).map((p) => ({
        hostPort: p.hostPort,
        containerPort: p.containerPort,
      })),
    };
    await InstanceModel.updateOne({ _id: instanceId }, { $set: patch }).exec();
  }

  setStatus(instanceId: string, status: InstanceStatus, message?: string): Promise<void> {
    const patch: Record<string, unknown> = { status };
    if (message) patch.errorMessage = message;
    return InstanceModel.updateOne(
      { _id: instanceId },
      { $set: patch },
    ).exec() as unknown as Promise<void>;
  }
  clearError(instanceId: string): Promise<void> {
    return InstanceModel.updateOne(
      { _id: instanceId },
      { $unset: { errorMessage: '' } },
    ).exec() as unknown as Promise<void>;
  }
  async getOwnedIps(instanceId: string): Promise<IPv4[]> {
    const inst = (await InstanceModel.findOne({ _id: instanceId, deletedAt: null })
      .select('ip')
      .lean()
      .exec()) as InstanceDoc | null;
    return inst?.ip ? [inst.ip as IPv4] : [];
  }
  async releaseOwnedIp(instanceId: string, ip: IPv4): Promise<void> {
    const inst = (await InstanceModel.findOne({ _id: instanceId, deletedAt: null, ip })
      .lean()
      .exec()) as InstanceDoc | null;
    if (inst) {
      await InstanceModel.updateOne({ _id: instanceId }, { $unset: { ip: '' } }).exec();
      // Control-plane IPAM (engine) owns pool state; the instance row is a
      // secondary index. Pool deallocation is the engine's job via IPAM.release.
    }
  }
}

/* ----------------------------------------------------------------------- *
 * CapacityStore: Node model capacity accounting (atomic optimistic-lock)
 *----------------------------------------------------------------------- */

export class MongooseCapacityStore implements CapacityStore {
  async listOnlineNodes(): Promise<ComputeNode[]> {
    const nodes = (await NodeModel.find({ status: 'ONLINE' }).lean().exec()) as NodeDoc[];
    return nodes.map((n): ComputeNode => ({
      id: n._id,
      name: n.name ?? n._id,
      ip: n.ip ?? undefined,
      status: 'ONLINE',
      provider: n.provider ?? 'docker',
      region: n.region ?? 'default',
      total: { cpu: n.totalCpu ?? 0, ramMb: n.totalRamMb ?? 0, storageGb: n.totalStorageGb ?? 0 },
      reserved: {
        cpu: n.reservedCpu ?? 0,
        ramMb: n.reservedRamMb ?? 0,
        storageGb: n.reservedStorageGb ?? 0,
      },
      allocated: {
        cpu: n.allocatedCpu ?? 0,
        ramMb: n.allocatedRamMb ?? 0,
        storageGb: n.allocatedStorageGb ?? 0,
      },
    }));
  }

  async reserve(nodeId: string, ask: ResourceAsk): Promise<boolean> {
    const res = await NodeModel.updateOne(
      {
        _id: nodeId,
        status: 'ONLINE',
        $expr: {
          $and: [
            {
              $gte: [
                { $subtract: ['$totalCpu', { $add: ['$reservedCpu', '$allocatedCpu', ask.cpu] }] },
                0,
              ],
            },
            {
              $gte: [
                {
                  $subtract: [
                    '$totalRamMb',
                    { $add: ['$reservedRamMb', '$allocatedRamMb', ask.ramMb] },
                  ],
                },
                0,
              ],
            },
            {
              $gte: [
                {
                  $subtract: [
                    '$totalStorageGb',
                    { $add: ['$reservedStorageGb', '$allocatedStorageGb', ask.storageGb] },
                  ],
                },
                0,
              ],
            },
          ],
        },
      },
      {
        $inc: {
          allocatedCpu: ask.cpu,
          allocatedRamMb: ask.ramMb,
          allocatedStorageGb: ask.storageGb,
        },
      },
    ).exec();
    return res.modifiedCount === 1;
  }

  async release(nodeId: string, ask: ResourceAsk): Promise<void> {
    await NodeModel.updateOne(
      { _id: nodeId },
      {
        $inc: {
          allocatedCpu: -ask.cpu,
          allocatedRamMb: -ask.ramMb,
          allocatedStorageGb: -ask.storageGb,
        },
      },
    ).exec();
  }
}

/* ----------------------------------------------------------------------- *
 * AuditLog bridge + secure clean-up
 *----------------------------------------------------------------------- */

export class MongoAuditLog implements AuditLog {
  async write(event: Omit<AuditEvent, 'timestamp'>): Promise<void> {
    await AuditLogModel.create({
      userId: event.actor.userId,
      action: event.action,
      resource: event.resource,
      resourceId: event.resourceId,
      instanceId: event.instanceId,
      metadata: event.metadata,
      ip: event.ip,
      userAgent: event.userAgent,
    });
  }
  async query(q: Parameters<AuditLog['query']>[0] = {}): Promise<AuditEvent[]> {
    const docs = await AuditLogModel.find(q as Record<string, unknown>)
      .lean()
      .exec();
    return (docs ?? []).map((doc): AuditEvent => {
      const d = doc as {
        timestamp?: Date;
        userId?: string;
        role?: string;
        action?: string;
        resource?: string;
        resourceId?: string;
        instanceId?: string;
        metadata?: Record<string, unknown>;
        ip?: string;
        userAgent?: string;
      };
      return {
        timestamp: d.timestamp?.toISOString() ?? new Date().toISOString(),
        actor: { userId: d.userId, role: (d.role as Role | undefined) ?? 'CUSTOMER' },
        action: d.action as AuditEvent['action'],
        resource: d.resource as AuditEvent['resource'],
        resourceId: d.resourceId,
        instanceId: d.instanceId,
        metadata: d.metadata,
        ip: d.ip,
        userAgent: d.userAgent,
      };
    });
  }
}

/* ----------------------------------------------------------------------- *
 * IPAM bridge
 *----------------------------------------------------------------------- */

export class MongooseIpam implements IPAM {
  async createPool(
    cidr: string,
    gatewayIp: IPv4,
  ): Promise<{
    cidr: string;
    gatewayIp: IPv4;
    allocations: Map<
      IPv4,
      { ip: IPv4; nodeId: string; instanceId?: string; status: 'free' | 'reserved' | 'allocated' }
    >;
  }> {
    const base = cidr.split('/')[0].split('.').map(Number);
    const bits = parseInt(cidr.split('/')[1], 10);
    const hostBits = 32 - bits;
    const count = 1 << Math.max(0, Math.min(hostBits, 16));
    const first = (base[0] << 24) | (base[1] << 16) | (base[2] << 8) | base[3];
    const last = first + count - 1;
    const gatewayParts = gatewayIp.split('.').map(Number);
    const gatewayNum =
      (gatewayParts[0] << 24) | (gatewayParts[1] << 16) | (gatewayParts[2] << 8) | gatewayParts[3];

    for (let i = 0; i < count; i++) {
      const addr = first + i;
      if (i === 0 || addr === last || addr === gatewayNum) continue;
      const ip = [
        (addr >>> 24) & 0xff,
        (addr >>> 16) & 0xff,
        (addr >>> 8) & 0xff,
        addr & 0xff,
      ].join('.');
      await IpAllocationModel.updateOne(
        { _id: ip },
        {
          $setOnInsert: { ip, cidr, gatewayIp, nodeId: '', instanceId: '', status: 'free' },
        },
        { upsert: true },
      ).exec();
    }
    return { cidr, gatewayIp, allocations: new Map() };
  }

  async allocate(instanceId: string, nodeId: string): Promise<{ ip: IPv4; nodeId: string }> {
    const alloc = await IpAllocationModel.findOneAndUpdate(
      { status: 'free' },
      { $set: { status: 'reserved', instanceId, nodeId, reservedAt: new Date() } },
      { sort: { _id: 1 }, new: true },
    ).exec();
    if (!alloc) throw new Error('NO_FREE_IP');
    return { ip: alloc.ip, nodeId: alloc.nodeId || nodeId };
  }

  async release(ip: IPv4): Promise<void> {
    await IpAllocationModel.updateOne(
      { ip },
      { $set: { status: 'free', instanceId: '', nodeId: '', releasedAt: new Date() } },
    ).exec();
  }

  async ownerOf(ip: IPv4): Promise<string | undefined> {
    const alloc = await IpAllocationModel.findOne({ ip, status: { $ne: 'free' } }).exec();
    return alloc?.nodeId;
  }

  async statusOf(ip: IPv4): Promise<'free' | 'reserved' | 'allocated' | 'unknown'> {
    const alloc = await IpAllocationModel.findOne({ ip }).exec();
    if (!alloc) return 'unknown';
    return alloc.status;
  }
}

export class NoOpCleanUp implements InstanceCleanUp {
  async releasePorts(): Promise<void> {}
  async revokeCredentials(): Promise<void> {}
  async destroyVolumes(): Promise<void> {}
  async revokeDomains(): Promise<void> {}
  async dropFirewallRules(): Promise<void> {}
}

/* ----------------------------------------------------------------------- *
 * Nest wiring
 *----------------------------------------------------------------------- */

@Injectable()
export class InstancePlatformService {
  private readonly logger = new Logger(InstancePlatformService.name);

  constructor(
    private readonly adapters: AdapterRegistry,
    private readonly config: ConfigService,
    private readonly store: MongooseInstanceStore = new MongooseInstanceStore(),
    private readonly capacity: MongooseCapacityStore = new MongooseCapacityStore(),
    private readonly audit: MongoAuditLog = new MongoAuditLog(),
  ) {}

  /**
   * Build a SecureProvisioningEngine wired to Backend persistence + compute.
   *
   * The Go node agent now implements routeIp/unrouteIp/applyFirewall, so the
   * bridge delegates routed-networking ops to it. Shared-mode provisioning is
   * unaffected; routed mode is live once a new agent binary ships with these
   * RPCs (see `apps/node-agent/internal/server/network.go`).
   *
   * `overrides` are intended for integration tests / non-production hosts;
   * production callers get the default Mongoose-backed stores.
   */
  createSecureEngine(
    ipam: IPAM,
    overrides?: {
      store?: InstanceStore;
      capacity?: CapacityStore;
      audit?: AuditLog;
      adapterLookup?: AdapterLookup;
    },
  ): SecureProvisioningEngine {
    const scheduler = new InstanceScheduler(overrides?.capacity ?? this.capacity);
    const engine = new ProvisioningEngine(
      scheduler,
      overrides?.store ?? this.store,
      overrides?.adapterLookup ?? this.makeAdapterLookup(),
      ipam,
    );
    return new SecureProvisioningEngine(engine, overrides?.audit ?? this.audit, new NoOpCleanUp());
  }

  private makeAdapterLookup(): AdapterLookup {
    return {
      forNode: async (nodeId: string) => {
        const node = (await NodeModel.findOne({ _id: nodeId, deletedAt: null })
          .lean()
          .exec()) as NodeDoc | null;
        if (!node) throw new AppError('NOT_FOUND', `Node ${nodeId} not found`, 404);
        const hmacSecret = node.agentHmacSecret
          ? aes256GcmDecrypt(node.agentHmacSecret, this.config.get<string>('ONBOARD_ENC_KEY', ''))
          : undefined;
        const backend = this.adapters.forNode({
          id: node._id,
          provider: node.provider ?? 'docker',
          agentUrl: node.agentUrl ?? undefined,
          hmacSecret,
        });
        return new ProviderAdapterBridge(backend);
      },
      nodeMeta: async (nodeId: string) => {
        const node = (await NodeModel.findOne({ _id: nodeId }).lean().exec()) as NodeDoc | null;
        return { ip: node?.ip, name: node?.name };
      },
    };
  }
}
