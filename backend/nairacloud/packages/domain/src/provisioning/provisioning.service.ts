import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AppError, aes256GcmDecrypt, JOBS, randomToken } from '@nairacloud/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import {
  AppModel,
  InstanceModel,
  InstanceStatus,
  NodeModel,
  PaymentModel,
  PaymentStatus,
  PlanModel,
  SshKeyModel,
  SubscriptionModel,
  UserModel,
  WaitlistEntryModel,
} from '@nairacloud/mongoose';
import {
  AdapterRegistry,
  type InstanceSpec,
  type ProviderInstanceRef,
} from '@nairacloud/provider-adapter';
import {
  envFileWriteCommand,
  installMarketplaceAppInGuest,
  isMarketplaceAppImage,
} from './marketplace-app-install';
import { NotificationsService } from '../notifications/notifications.service';
import { PlatformDnsService } from '../platform-dns/platform-dns.service';
import { RealtimePublisher } from '../realtime/realtime.publisher';
import { SchedulerService } from '../scheduler/scheduler.service';
import { hostsForRoute, normalizeRoutes, platformRouteHostname } from '../instances/site-routes';
import { isManualAllocation } from '../plans/allocation-mode';
import { SshSession } from '../nodes/onboarding/ssh-executor';
import { resolveNodeSshCreds, type NodeSshRecord } from '../nodes/node-ssh-creds';

function shQuote(value: string): string {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

/** Marketplace app containers run Docker-based apps; deny direct SSH access.
 * SSH is only granted when the user rebuilds back to an empty OS image. */
function sshEnabledFor(image: string): boolean {
  return !isMarketplaceAppImage(String(image));
}

/** Guest capability profile. Docker-pool nodes always get docker|full so
 * leftovers on allowsContainerization hosts pick up DinD on rebuild/create. */
function resolveCapSet(
  planCap: string | undefined,
  node: { allowsContainerization?: boolean },
): NonNullable<InstanceSpec['capSet']> {
  const plan = (planCap || 'minimal').toLowerCase();
  if (node.allowsContainerization === true) {
    return plan === 'full' ? 'full' : 'docker';
  }
  return 'minimal';
}

/** Parse a URL, or null when it is missing or malformed. */
function safeUrl(value?: string): URL | null {
  if (!value) return null;
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

@Injectable()
export class ProvisioningService {
  private readonly logger = new Logger(ProvisioningService.name);

  constructor(
    private readonly scheduler: SchedulerService,
    private readonly adapters: AdapterRegistry,
    private readonly notifications: NotificationsService,
    private readonly realtime: RealtimePublisher,
    private readonly config: ConfigService,
    private readonly platformDns: PlatformDnsService,
    @InjectQueue('provisioning') private readonly provisioningQueue: Queue,
  ) {}

  /**
   * Deplogram is provisioned as a hosting-platform partner: its customers
   * cannot wait for a NairaCloud operator to hand-pick a node, so these
   * partner instances always self-allocate even when the catalog plan is
   * configured for manual allocation. Other partners/orders keep manual
   * allocation semantics.
   */
  private isDeplogramPlatformInstance(instance: { partnerId?: string | null }): boolean {
    const get = typeof this.config?.get === 'function'
      ? this.config.get.bind(this.config)
      : null;
    const configured = get ? String(get('DEPLOGRAM_PARTNER_PROGRAM_ID') ?? '').trim() : '';
    const partnerId = instance?.partnerId ? String(instance.partnerId) : '';
    return Boolean(configured && partnerId && partnerId === configured);
  }

  /**
   * Place an instance on a node. Pass `nodeId` to pin a specific cluster
   * (manual allocation). Manual plans without a nodeId stay waitlisted.
   */
  async provision(instanceId: string, opts?: { nodeId?: string }): Promise<void> {
    const instance = await InstanceModel.findOne({ _id: instanceId });
    if (!instance) throw new AppError('NOT_FOUND', 'Instance not found', 404);
    const [plan, sshKey, user] = await Promise.all([
      PlanModel.findOne({ _id: instance.planId }),
      SshKeyModel.findOne({ _id: instance.sshKeyId }),
      UserModel.findOne({ _id: instance.userId }),
    ]);
    if (!plan) throw new AppError('NOT_FOUND', 'Plan not found', 404);

    if (plan.priceNgn > 0 && !instance.partnerBuild && !this.isDeplogramPlatformInstance(instance)) {
      const paid = await PaymentModel.findOne({
        instanceId,
        status: PaymentStatus.SUCCESS,
      });
      if (!paid) {
        throw new AppError('PAYMENT_REQUIRED', 'Payment has not succeeded', 402);
      }
    }

    const ask = {
      cpu: plan.cpu,
      ramMb: plan.ramMb,
      storageGb: plan.storageGb,
    };
    const scheduleOpts = {
      userId: instance.userId,
      image: instance.image,
      capSet: (plan as { capSet?: string }).capSet ?? 'minimal',
    };

    // Dedicated / manual plans wait for an operator to pick the cluster,
    // except Deplogram platform orders which must self-allocate.
    if (
      isManualAllocation(plan) &&
      !opts?.nodeId &&
      !this.isDeplogramPlatformInstance(instance)
    ) {
      await this.waitlistInstance(instance, plan, 'MANUAL_ALLOCATION', 'Awaiting manual cluster allocation');
      return;
    }

    await this.progress(instance.id, instance.userId, 'scheduling');
    let selectedNodeId: string;
    if (opts?.nodeId) {
      const node = await NodeModel.findOne({ _id: opts.nodeId });
      if (!node) throw new AppError('NOT_FOUND', 'Target node not found', 404);
      if (node.status !== 'ONLINE') {
        throw new AppError('NODE_UNAVAILABLE', `Node is ${node.status}, need ONLINE`, 409);
      }
      // Private/dedicated hosts: ensure the customer can land here again later.
      if ((node as { isPrivate?: boolean }).isPrivate) {
        const allow = (((node as { privateAllowUserIds?: string[] }).privateAllowUserIds ?? []) as string[]).map(
          String,
        );
        if (!allow.includes(instance.userId)) {
          await NodeModel.updateOne(
            { _id: node.id },
            { $addToSet: { privateAllowUserIds: instance.userId }, $set: { updatedAt: new Date() } },
          );
        }
      }
      selectedNodeId = node.id;
    } else {
      const selected = await this.scheduler.selectNode(ask, scheduleOpts);
      if (!selected.ok) {
        await this.waitlistInstance(instance, plan, selected.reason, selected.detail, true);
        return;
      }
      selectedNodeId = selected.node.id;
    }

    await this.progress(instance.id, instance.userId, 'reserving-capacity');
    const reserved = await this.scheduler.reserveCapacity(selectedNodeId, ask);
    if (!reserved) {
      throw new AppError('NO_CAPACITY', 'Lost reservation race; retry', 409);
    }

    const selectedNode = await NodeModel.findOne({ _id: selectedNodeId });
    if (!selectedNode) {
      await this.scheduler.releaseCapacity(selectedNodeId, ask);
      throw new AppError('NOT_FOUND', 'Target node not found', 404);
    }

    try {
      // Atomic claim: only one allocator may attach a node to a waitlisted/creating order.
      const claimed = await InstanceModel.findOneAndUpdate(
        {
          _id: instance.id,
          status: {
            $in: [InstanceStatus.WAITLISTED, InstanceStatus.CREATING],
          },
          $or: [{ nodeId: null }, { nodeId: { $exists: false } }, { nodeId: '' }],
        },
        { $set: { nodeId: selectedNode.id, status: InstanceStatus.BOOTING, updatedAt: new Date() } },
        { new: true },
      );
      if (!claimed) {
        await this.scheduler.releaseCapacity(selectedNodeId, ask);
        const current = await InstanceModel.findOne({ _id: instance.id }).select({
          status: 1,
          nodeId: 1,
        });
        if (current?.nodeId && String(current.nodeId) !== String(selectedNode.id)) {
          throw new AppError(
            'ALREADY_ALLOCATED',
            'This order was already allocated to another node',
            409,
          );
        }
        if (current?.status === InstanceStatus.BOOTING || current?.status === InstanceStatus.RUNNING) {
          throw new AppError('ALREADY_ALLOCATED', 'Provisioning already in progress', 409);
        }
        // Fallback for non-waitlist paths that already had a nodeId (rebuild/retry).
        await InstanceModel.updateOne(
          { _id: instance.id },
          { $set: { nodeId: selectedNode.id, status: InstanceStatus.BOOTING, updatedAt: new Date() } },
        );
      }
      await this.progress(instance.id, instance.userId, 'creating-runtime');

      const adapter = this.adapterFor(selectedNode as any);
      let rootPassword: string | undefined;
      if (instance.authMethod === 'password' && instance.rootPasswordEnc) {
        const encKey = this.config.get<string>('ONBOARD_ENC_KEY') || '';
        if (encKey) {
          try {
            rootPassword = aes256GcmDecrypt(instance.rootPasswordEnc, encKey);
          } catch (err) {
            this.logger.error(`Could not decrypt root password for ${instance.id}: ${err}`);
          }
        }
      }
      const ref = await adapter.createInstance({
        instanceId: instance.id,
        hostname: instance.hostname,
        image: instance.image,
        cpu: plan.cpu,
        ramMb: plan.ramMb,
        storageGb: plan.storageGb,
        // Marketplace app containers run Docker-based apps; deny direct SSH
        // access. SSH is only granted when the user rebuilds back to an empty
        // OS image.
        sshPublicKey:
          sshEnabledFor(instance.image) && instance.authMethod !== 'password'
            ? (sshKey?.publicKey ?? '')
            : '',
        rootPassword: sshEnabledFor(instance.image) ? rootPassword : undefined,
        nodeId: selectedNode.id,
        // Surface the host node's public IPv4 and friendly name in the
        // instance MOTD so users see their real cluster address instead of
        // the container's docker0 address (172.17.x.x).
        nodePublicIp: (selectedNode as any).ip ?? undefined,
        nodeName: (selectedNode as any).name ?? undefined,
        // Docker-pool nodes get docker|full even when the plan row is still
        // "minimal" (legacy leftovers / single-pool fleets).
        capSet: resolveCapSet(
          (plan as any).capSet,
          selectedNode as { allowsContainerization?: boolean },
        ),
        // Pass explicit port mappings from the plan for services-only
        // deployments (e.g. hosting API backends on ports 80, 443, 3000).
        portMappings: (plan as any).portMappings ?? undefined,
      });

      await InstanceModel.updateOne(
        { _id: instance.id },
        {
          $set: {
            status: InstanceStatus.RUNNING,
            ip: ref.ip ?? undefined,
            sshPort: ref.sshPort ?? undefined,
            providerRef: ref.externalId,
            portMappings: ref.portMappings ?? [],
          },
        },
      );
      await this.pushSiteRoutes(instance as any, selectedNode as any, adapter, ref.externalId);

      // Link customer-supplied secrets/dependency values (and any managed
      // services we host) into the guest so the app can read them at runtime.
      try {
        await this.progress(instance.id, instance.userId, 'injecting-env');
        const fullNode = await this.NodeById(selectedNode.id);
        const envMap: Record<string, string> = {};
        const encKey = this.config.get<string>('ONBOARD_ENC_KEY') || '';
        if (encKey && (instance as any).envEnc) {
          for (const [k, v] of Object.entries((instance as any).envEnc as Record<string, string>)) {
            try {
              envMap[k] = aes256GcmDecrypt(v, encKey);
            } catch (e) {
              this.logger.warn(`could not decrypt ${k} for ${instance.id}`);
            }
          }
        }
        const managed = ((instance as any).managedServices ?? []) as string[];
        for (const dep of managed) {
          if (dep === 'postgres' && !envMap.DATABASE_URL) {
            const dbName = `nc_${String(instance.id).slice(-8)}`;
            const dbUser = 'nc';
            const dbPass = randomToken(8);
            // Join the guest's network namespace so the app reaches the DB on
            // 127.0.0.1 and tenants never collide on host ports.
            const run = `docker run -d --name nc-${instance.id}-postgres --network container:nc-${instance.id} -v nc-${instance.id}-postgres-data:/var/lib/postgresql/data -e POSTGRES_USER=${dbUser} -e POSTGRES_PASSWORD=${dbPass} -e POSTGRES_DB=${dbName} --restart unless-stopped postgres:16`;
            await this.runSharedContainer(fullNode, String(instance.id), 'postgres', run);
            envMap.DATABASE_URL = `postgres://${dbUser}:${dbPass}@127.0.0.1:5432/${dbName}`;
          }
          if (dep === 'redis' && !envMap.REDIS_URL) {
            const rp = randomToken(8);
            await this.runSharedContainer(
              fullNode,
              String(instance.id),
              'redis',
              `docker run -d --name nc-${instance.id}-redis --network container:nc-${instance.id} -v nc-${instance.id}-redis-data:/data --restart unless-stopped redis:7 redis-server --requirepass ${rp}`,
            );
            envMap.REDIS_URL = `redis://:${rp}@127.0.0.1:6379`;
          }
          if (dep === 'mysql' && !envMap.DATABASE_URL) {
            const dbName = `nc_${String(instance.id).slice(-8)}`;
            const dbPass = randomToken(8);
            await this.runSharedContainer(
              fullNode,
              String(instance.id),
              'mysql',
              `docker run -d --name nc-${instance.id}-mysql --network container:nc-${instance.id} -v nc-${instance.id}-mysql-data:/var/lib/mysql -e MYSQL_ROOT_PASSWORD=${dbPass} -e MYSQL_DATABASE=${dbName} --restart unless-stopped mysql:8`,
            );
            envMap.DATABASE_URL = `mysql://root:${dbPass}@127.0.0.1:3306/${dbName}`;
          }
        }
        // Apps that generate absolute URLs need the public host the edge
        // serves them on.
        if (isMarketplaceAppImage(String(instance.image))) {
          const installed = (instance as any).installedApp;
          const routeLabel =
            installed?.routeLabel || installed?.installId || String(instance.image).slice(0, 4);
          const publicHost = platformRouteHostname(routeLabel, instance.hostname);
          if (String(instance.image) === 'n8n' && publicHost) {
            envMap.N8N_HOST = publicHost;
            envMap.N8N_PROTOCOL = 'https';
            envMap.WEBHOOK_URL = `https://${publicHost}/`;
            envMap.N8N_EDITOR_BASE_URL = `https://${publicHost}/`;
          }
        }
        // Write once, with managed-service URLs included: Docker apps read it
        // from the host, in-guest installers (gitea) from inside the guest.
        if (Object.keys(envMap).length || isMarketplaceAppImage(String(instance.image))) {
          const envPath = `/opt/nairacloud/instances/${instance.id}.env`;
          const script = envFileWriteCommand(envPath, envMap);
          await this.execOnNode(fullNode, script);
          await this.execInGuest(fullNode, instance.id, script);
          (instance as any)._envFilePath = envPath;
        }
      } catch (err) {
        this.logger.warn(
          `env injection ${instance.id}: ${err instanceof Error ? err.message : String(err)}`,
        );
        // An app without its env is the exact failure customers report, so
        // fail the provision instead of starting it half-configured.
        if (isMarketplaceAppImage(String(instance.image))) throw err;
      }

      // Apps install into the cluster: keep main site on web/:80 and put the
      // app on its short-id route `{installId}-{hostname}.nairacloud.xyz`.
      if (isMarketplaceAppImage(String(instance.image))) {
        try {
          await this.progress(instance.id, instance.userId, 'installing-app');
          const fullNode = await this.NodeById(selectedNode.id);
          const envPath = `/opt/nairacloud/instances/${instance.id}.env`;

          const existing = instance as {
            installedApp?: {
              installId?: string;
              routeLabel?: string;
              slug?: string;
              name?: string;
            } | null;
            routes?: Array<{ label: string; originPort: number; customDomains?: string[] }>;
          };
          const installId =
            existing.installedApp?.installId ||
            existing.installedApp?.routeLabel ||
            String(instance.image).slice(0, 4);
          const routeLabel = existing.installedApp?.routeLabel || installId;

          const originPort = await installMarketplaceAppInGuest({
            image: String(instance.image),
            instanceId: String(instance.id),
            exec: async (script) => {
              await this.execOnNode(fullNode, script);
            },
            execInGuest: async (script) => {
              await this.execInGuest(fullNode, instance.id, script);
            },
            envFile: envPath,
          });
          if (originPort) {
            const routes = [
              { label: 'web', originPort, customDomains: [] as string[] },
              { label: routeLabel, originPort, customDomains: instance.customDomains ?? [] },
            ];
            await InstanceModel.updateOne(
              { _id: instance.id },
              {
                $set: {
                  webOriginPort: originPort,
                  routes,
                  installedApp: {
                    slug: existing.installedApp?.slug || String(instance.image),
                    name: existing.installedApp?.name || String(instance.image),
                    installId,
                    routeLabel,
                    originPort,
                    installedAt: new Date(),
                  },
                },
              },
            );
            const refreshed = await InstanceModel.findById(instance.id);
            await this.pushSiteRoutes(
              refreshed as any,
              selectedNode as any,
              adapter,
              ref.externalId,
            );
          }
        } catch (err) {
          this.logger.warn(
            `marketplace install ${instance.id} image=${instance.image}: ${err instanceof Error ? err.message : String(err)}`,
          );
          throw err;
        }
      }

      await WaitlistEntryModel.updateMany(
        { instanceId: instance.id },
        { $set: { status: 'fulfilled', fulfilledAt: new Date() } },
      );
      await this.progress(instance.id, instance.userId, 'running');
      // Dedicated "order processed" email when the guest is live (not a generic status ping).
      if (user) await this.notifications.orderReady(instance.id);
    } catch (err) {
      this.logger.error(err);
      await this.scheduler.releaseCapacity(selectedNode.id, ask);
      await InstanceModel.updateOne(
        { _id: instance.id },
        {
          $set: {
            status: InstanceStatus.ERROR,
            errorMessage: err instanceof Error ? err.message : String(err),
          },
        },
      );
      await this.realtime.instanceStatus(instance.id, instance.userId, InstanceStatus.ERROR);
      throw err;
    }
  }

  /** Park an instance until capacity or an operator picks a cluster. */
  private async waitlistInstance(
    instance: { id: string; userId: string; hostname: string; planId: string },
    plan: { name: string },
    reason: string,
    detail: string,
    notifyClusterFull = false,
  ): Promise<void> {
    await InstanceModel.updateOne(
      { _id: instance.id },
      { $set: { status: InstanceStatus.WAITLISTED } },
    );
    const existing = await WaitlistEntryModel.findOne({ instanceId: instance.id });
    await WaitlistEntryModel.findOneAndUpdate(
      { instanceId: instance.id },
      {
        $set: { status: 'waiting' },
        $setOnInsert: {
          userId: instance.userId,
          instanceId: instance.id,
          planId: instance.planId,
        },
      },
      { upsert: true, new: true },
    );
    await this.realtime.instanceStatus(instance.id, instance.userId, InstanceStatus.WAITLISTED);
    if (!existing) {
      await this.notifications.orderPlaced({
        userId: instance.userId,
        hostname: instance.hostname,
        planName: plan.name,
        manual: reason === 'MANUAL_ALLOCATION',
      });
      if (notifyClusterFull) {
        await this.notifications.clusterFull({
          userId: instance.userId,
          hostname: instance.hostname,
          planName: plan.name,
          reason,
        });
      }
    }
    this.logger.warn(`instance ${instance.id} waitlisted reason=${reason} — ${detail}`);
  }

  /**
   * Re-attempt provisioning for every waitlisted instance. Runs on a short
   * timer; each instance is attempted independently so one failure does not
   * block the rest. Manual-allocation plans are skipped until an admin pairs
   * them to a cluster.
   */
  async sweepWaitlist(): Promise<void> {
    const waitlisted = await InstanceModel.find({
      status: InstanceStatus.WAITLISTED,
      deletedAt: null,
    });
    if (waitlisted.length === 0) return;
    let fulfilled = 0;
    for (const instance of waitlisted) {
      try {
        const plan = await PlanModel.findOne({ _id: instance.planId });
        if (
          plan &&
          isManualAllocation(plan) &&
          !this.isDeplogramPlatformInstance(instance)
        ) continue;
        await this.provision(instance.id);
        // provision() flips WAITLISTED → RUNNING (or back to WAITLISTED).
        const after = await InstanceModel.findById(instance.id).select('status');
        if (after?.status === InstanceStatus.RUNNING) fulfilled++;
      } catch (err) {
        this.logger.warn(
          `waitlist sweep: ${instance.id} failed: ${err instanceof Error ? err.message : err}`,
        );
      }
    }
    if (fulfilled) this.logger.log(`waitlist sweep: ${fulfilled} instance(s) provisioned`);
  }

  /**
   * Safety net: an instance can sit in CREATING forever if its provisioning
   * job was lost (worker restart, queue purge, duplicate-add race). Re-queue
   * any that have been stuck past the grace window. Paid instances are only
   * re-queued when their payment is confirmed, so we never provision an
   * unpaid order.
   */
  async sweepCreating(graceMs: number = 2 * 60 * 1000): Promise<void> {
    const cutoff = new Date(Date.now() - graceMs);
    const stuck = await InstanceModel.find({
      status: InstanceStatus.CREATING,
      deletedAt: null,
      createdAt: { $lt: cutoff },
    });
    if (stuck.length === 0) return;
    this.logger.log(`creating-sweep: ${stuck.length} stuck instance(s) — re-queuing`);
    for (const instance of stuck) {
      try {
        const plan = await PlanModel.findOne({ _id: instance.planId });
        // Manual plans belong on the waitlist until an admin allocates a node,
        // except Deplogram platform orders which must self-allocate.
        if (
          plan &&
          isManualAllocation(plan) &&
          !this.isDeplogramPlatformInstance(instance)
        ) {
          const paid =
            instance.partnerBuild ||
            (plan.priceNgn === 0
              ? true
              : Boolean(
                  await PaymentModel.findOne({
                    instanceId: instance.id,
                    status: PaymentStatus.SUCCESS,
                  }),
                ));
          if (paid) {
            await this.waitlistInstance(
              instance,
              plan,
              'MANUAL_ALLOCATION',
              'Awaiting manual cluster allocation',
            );
          }
          continue;
        }
        // Only re-queue paid (or free) instances. A paid instance whose
        // payment never succeeded must not be provisioned. Deplogram partner
        // orders are wholesale-billed and always eligible.
        if (instance.partnerBuild || this.isDeplogramPlatformInstance(instance)) {
          await this.provisioningQueue.add(
            JOBS.PROVISION_INSTANCE,
            { instanceId: instance.id },
            { attempts: 3, backoff: { type: 'exponential', delay: 5000 } },
          );
          continue;
        }
        if (plan && plan.priceNgn === 0) {
          await this.provisioningQueue.add(
            JOBS.PROVISION_INSTANCE,
            { instanceId: instance.id },
            { attempts: 3, backoff: { type: 'exponential', delay: 5000 } },
          );
          continue;
        }
        const paid = await PaymentModel.findOne({
          instanceId: instance.id,
          status: PaymentStatus.SUCCESS,
        });
        if (paid) {
          await this.provisioningQueue.add(
            JOBS.PROVISION_INSTANCE,
            { instanceId: instance.id },
            { attempts: 3, backoff: { type: 'exponential', delay: 5000 } },
          );
        }
      } catch (err) {
        this.logger.warn(
          `creating-sweep: ${instance.id} failed: ${err instanceof Error ? err.message : err}`,
        );
      }
    }
  }

  /**
   * Finalizer for instances that never completed deletion (worker crash mid-
   * delete, queue purge). Marks them DELETED and releases capacity so the
   * node can accept new placements. DNS + subscription cleanup are idempotent
   * and best-effort, so a hard mark is safe even when the runtime is gone.
   */
  async sweepDeleting(graceMs: number = 15 * 60 * 1000): Promise<void> {
    const cutoff = new Date(Date.now() - graceMs);
    const stuck = await InstanceModel.find({
      status: InstanceStatus.DELETING,
      createdAt: { $lt: cutoff },
    });
    if (stuck.length === 0) return;
    this.logger.log(`deleting-sweep: ${stuck.length} stuck instance(s) — hard-deleting`);
    for (const instance of stuck) {
      try {
        const node = instance.nodeId ? await this.NodeById(instance.nodeId) : null;
        const plan = await PlanModel.findOne({ _id: instance.planId });
        if (node && plan) {
          await this.scheduler.releaseCapacity(node.id, {
            cpu: plan.cpu,
            ramMb: plan.ramMb,
            storageGb: plan.storageGb,
          });
        }
        await InstanceModel.updateOne(
          { _id: instance.id },
          { $set: { status: InstanceStatus.DELETED, deletedAt: new Date() } },
        );
        await SubscriptionModel.updateMany(
          { instanceId: instance.id, status: { $ne: 'CANCELLED' } },
          { $set: { status: 'CANCELLED', cancelledAt: new Date() } },
        );
      } catch (err) {
        this.logger.warn(
          `deleting-sweep: ${instance.id} failed: ${err instanceof Error ? err.message : err}`,
        );
      }
    }
  }

  async destroy(instanceId: string): Promise<void> {
    const instance = await InstanceModel.findOne({ _id: instanceId });
    if (!instance) return;
    const node = instance.nodeId ? await this.NodeById(instance.nodeId) : null;
    const plan = await PlanModel.findOne({ _id: instance.planId });
    if (node && instance.providerRef) {
      try {
        const adapter = this.adapterFor(node as any);
        await adapter.deleteInstance({
          instanceId: instance.id,
          nodeId: node.id,
          provider: node.provider,
          externalId: instance.providerRef,
        });
      } catch (err) {
        this.logger.warn(`deleteInstance failed: ${err}`);
      }
    }
    if (node && plan) {
      // Capacity is released even when providerRef is missing: allocation was
      // reserved when the instance booted, so it must be returned regardless
      // of whether the external runtime still exists.
      await this.scheduler.releaseCapacity(node.id, {
        cpu: plan.cpu,
        ramMb: plan.ramMb,
        storageGb: plan.storageGb,
      });
    }
    // DNS cleanup is best-effort but must run even when the adapter delete
    // failed — otherwise a deleted instance leaks A/AAAA records forever.
    if (node) {
      try {
        await this.platformDns.syncInstance(
          { id: instance.id, hostname: instance.hostname },
          [],
          node.ip,
          node.ipv6,
          normalizeRoutes(instance.routes ?? [], {
            webOriginPort: instance.webOriginPort,
            customDomains: instance.customDomains,
          }),
        );
      } catch (err) {
        this.logger.warn(`DNS cleanup failed for ${instance.id}: ${err}`);
      }
    }
    await InstanceModel.updateOne(
      { _id: instance.id },
      { $set: { status: InstanceStatus.DELETED, deletedAt: new Date() } },
    );
    await SubscriptionModel.updateMany(
      { instanceId: instance.id, status: { $ne: 'CANCELLED' } },
      { $set: { status: 'CANCELLED', cancelledAt: new Date() } },
    );
    await this.realtime.instanceStatus(instance.id, instance.userId, InstanceStatus.DELETED);
  }

  async rebuild(
    instanceId: string,
    image: string,
    authMethod?: 'ssh-key' | 'password',
    rootPassword?: string,
    sshKeyId?: string,
    env?: Record<string, string>,
    managedServices?: string[],
  ): Promise<void> {
    const instance = await InstanceModel.findOne({ _id: instanceId });
    const node = instance?.nodeId ? await this.NodeById(instance.nodeId) : null;
    if (!instance || !node || !instance.providerRef) {
      throw new AppError('NOT_PROVISIONED', 'Instance is not provisioned', 409);
    }
    const plan = await PlanModel.findOne({ _id: instance.planId });
    if (!plan) {
      throw new AppError('PLAN_MISSING', 'Cannot rebuild: the instance plan no longer exists', 409);
    }
    const adapter = this.adapterFor(node as any);
    const capacity = await adapter.getNodeCapacity(String(instance.nodeId));
    if (capacity.workspaceStorageRecovery !== true) {
      throw new AppError('WORKSPACE_RECOVERY_UNAVAILABLE', 'The cluster node must be upgraded before rebuilding.', 503);
    }


    // Wipe the existing instance before rebuilding so the new image starts
    // clean: remove managed service containers (postgres/redis/mysql) that
    // would otherwise conflict on the same host ports, and clear any leftover
    // marketplace app containers. The guest container itself is removed by
    // the adapter's createInstance (docker rm -f).
    // Capture the credentials before the wipe: managed data volumes are kept,
    // and postgres/mysql only honour POSTGRES_PASSWORD on first init.
    const previousEnv = await this.readInstanceEnv(node as any, instance.id);
    await this.wipeInstanceOnNode(node as any, instance.id);

    // Use the rebuild-time auth choice when provided, falling back to the
    // persisted instance values (the instances service updates the DB before
    // queuing this job, so both paths converge).
    const effectiveAuthMethod = authMethod ?? instance.authMethod;
    const effectiveSshKeyId = sshKeyId ?? instance.sshKeyId;

    let sshKey;
    if (effectiveAuthMethod === 'ssh-key' && effectiveSshKeyId) {
      sshKey = await SshKeyModel.findOne({ _id: effectiveSshKeyId });
    }
    let rootPasswordDecrypted: string | undefined;
    if (effectiveAuthMethod === 'password') {
      // Use the rebuild-time password if provided, otherwise decrypt the
      // persisted one. Never leave a password-auth instance without a password.
      if (rootPassword) {
        rootPasswordDecrypted = rootPassword;
      } else if (instance.rootPasswordEnc) {
        const encKey = this.config.get<string>('ONBOARD_ENC_KEY') || '';
        if (encKey) {
          try {
            rootPasswordDecrypted = aes256GcmDecrypt(instance.rootPasswordEnc, encKey);
          } catch (err) {
            this.logger.error(`Could not decrypt root password for ${instance.id}: ${err}`);
          }
        }
      }
    }

    const portMappings = (instance.portMappings ?? []).map(
      (pm: { hostPort: number; containerPort: number }) => ({
        hostPort: pm.hostPort,
        containerPort: pm.containerPort,
      }),
    );
    // Always pin SSH to the stored host port so rebuilds do not drift after
    // ports.json was lost or the agent allocated a new one.
    if (
      typeof instance.sshPort === 'number' &&
      instance.sshPort > 0 &&
      !portMappings.some(
        (pm: { hostPort: number; containerPort: number }) => pm.containerPort === 22,
      )
    ) {
      portMappings.unshift({ hostPort: instance.sshPort, containerPort: 22 });
    }
    const capSet = resolveCapSet(
      (plan as { capSet?: string } | null)?.capSet,
      node as { allowsContainerization?: boolean },
    );
    const nodePublicIp = (node as { ip?: string }).ip;
    const nodeName = (node as { name?: string }).name;

    const sshEnabled = !isMarketplaceAppImage(String(image));
    const spec: InstanceSpec = {
      instanceId: instance.id,
      hostname: instance.hostname,
      image,
      cpu: plan.cpu,
      ramMb: plan.ramMb,
      storageGb: plan.storageGb,
      // Marketplace app containers run Docker-based apps; deny direct SSH
      // access. SSH is only granted when the user rebuilds back to an empty
      // OS image.
      sshPublicKey:
        sshEnabled && effectiveAuthMethod !== 'password' ? (sshKey?.publicKey ?? '') : '',
      nodeId: node.id,
      ...(sshEnabled && rootPasswordDecrypted !== undefined
        ? { rootPassword: rootPasswordDecrypted }
        : {}),
      capSet,
      ...(nodePublicIp ? { nodePublicIp } : {}),
      ...(nodeName ? { nodeName } : {}),
      ...(portMappings.length ? { portMappings } : {}),
    };
    let ref: ProviderInstanceRef;
    try {
      ref = await adapter.createInstance(spec);
    } catch (err) {
      await InstanceModel.updateOne(
        { _id: instance.id },
        {
          $set: {
            status: InstanceStatus.ERROR,
            errorMessage: err instanceof Error ? err.message : String(err),
            updatedAt: new Date(),
          },
        },
      );
      throw err;
    }
    await InstanceModel.updateOne(
      { _id: instance.id },
      {
        $set: {
          status: InstanceStatus.RUNNING,
          image,
          providerRef: ref.externalId || instance.providerRef,
          ip: ref.ip ?? instance.ip,
          sshPort: ref.sshPort ?? instance.sshPort,
          portMappings: ref.portMappings ?? instance.portMappings ?? [],
          updatedAt: new Date(),
        },
      },
    );
    await this.pushSiteRoutes(
      instance as any,
      node as any,
      adapter,
      ref.externalId || instance.providerRef,
    );

    try {
      const fullNode = node as any;
      const envMap: Record<string, string> = {};
      const encKey = this.config.get<string>('ONBOARD_ENC_KEY') || '';
      if (encKey && (instance as any).envEnc) {
        for (const [k, v] of Object.entries((instance as any).envEnc as Record<string, string>)) {
          try {
            envMap[k] = aes256GcmDecrypt(v, encKey);
          } catch {}
        }
      }
      const managed = ((instance as any).managedServices ?? []) as string[];
      // Reuse the pre-rebuild credentials so the kept data volumes still open.
      const prevDb = safeUrl(previousEnv.DATABASE_URL);
      const prevRedis = safeUrl(previousEnv.REDIS_URL);
      for (const dep of managed) {
        if (dep === 'postgres' && !envMap.DATABASE_URL) {
          const dbName = prevDb?.pathname.slice(1) || `nc_${String(instance.id).slice(-8)}`;
          const dbUser = prevDb ? decodeURIComponent(prevDb.username) : 'nc';
          const dbPass = prevDb ? decodeURIComponent(prevDb.password) : randomToken(8);
          await this.runSharedContainer(
            fullNode,
            String(instance.id),
            'postgres',
            `docker run -d --name nc-${instance.id}-postgres --network container:nc-${instance.id} -v nc-${instance.id}-postgres-data:/var/lib/postgresql/data -e POSTGRES_USER=${dbUser} -e POSTGRES_PASSWORD=${dbPass} -e POSTGRES_DB=${dbName} --restart unless-stopped postgres:16`,
          );
          envMap.DATABASE_URL = `postgres://${dbUser}:${dbPass}@127.0.0.1:5432/${dbName}`;
        }
        if (dep === 'redis' && !envMap.REDIS_URL) {
          const rp = prevRedis ? decodeURIComponent(prevRedis.password) : randomToken(8);
          await this.runSharedContainer(
            fullNode,
            String(instance.id),
            'redis',
            `docker run -d --name nc-${instance.id}-redis --network container:nc-${instance.id} -v nc-${instance.id}-redis-data:/data --restart unless-stopped redis:7 redis-server --requirepass ${rp}`,
          );
          envMap.REDIS_URL = `redis://:${rp}@127.0.0.1:6379`;
        }
        if (dep === 'mysql' && !envMap.DATABASE_URL) {
          const dbName = prevDb?.pathname.slice(1) || `nc_${String(instance.id).slice(-8)}`;
          const dbPass = prevDb ? decodeURIComponent(prevDb.password) : randomToken(8);
          await this.runSharedContainer(
            fullNode,
            String(instance.id),
            'mysql',
            `docker run -d --name nc-${instance.id}-mysql --network container:nc-${instance.id} -v nc-${instance.id}-mysql-data:/var/lib/mysql -e MYSQL_ROOT_PASSWORD=${dbPass} -e MYSQL_DATABASE=${dbName} --restart unless-stopped mysql:8`,
          );
          envMap.DATABASE_URL = `mysql://root:${dbPass}@127.0.0.1:3306/${dbName}`;
        }
      }
      const envPath = `/opt/nairacloud/instances/${instanceId}.env`;
      const existingApp = (instance as any)?.installedApp;
      const installId = existingApp?.installId || String(image).slice(0, 4);
      const routeLabel = existingApp?.routeLabel || installId;
      const publicHost = platformRouteHostname(routeLabel, instance.hostname);
      if (String(image) === 'n8n' && publicHost) {
        envMap.N8N_HOST = publicHost;
        envMap.N8N_PROTOCOL = 'https';
        envMap.WEBHOOK_URL = `https://${publicHost}/`;
        envMap.N8N_EDITOR_BASE_URL = `https://${publicHost}/`;
      }
      if (Object.keys(envMap).length || isMarketplaceAppImage(String(image))) {
        const writeEnv = envFileWriteCommand(envPath, envMap);
        await this.execOnNode(fullNode, writeEnv);
        // Also write the env file inside the guest so in-guest installers
        // (gitea) can read it; the host path is not visible from the guest.
        await this.execInGuest(fullNode, instanceId, writeEnv);
      }
      if (isMarketplaceAppImage(String(image))) {
        await this.progress(instanceId, instance.userId, 'installing-app');
        const originPort = await installMarketplaceAppInGuest({
          image: String(image),
          instanceId: String(instanceId),
          // Base64-encode the script to avoid SSH+bash shell mangling of
          // special characters (&&, ||, &, >, quotes, newlines).
          exec: async (script) => {
            const encoded = Buffer.from(script).toString('base64');
            await this.execOnNode(fullNode, `echo '${encoded}' | base64 -d | bash`);
          },
          execInGuest: async (script) => {
            const encoded = Buffer.from(script).toString('base64');
            await this.execInGuest(fullNode, instanceId, `echo '${encoded}' | base64 -d | sh`);
          },
          envFile: envPath,
        });
        if (originPort) {
          const appRecord = await AppModel.findOne({ slug: String(image) }).lean();
          const appName = (appRecord as any)?.name || String(image);
          const routes = [
            { label: 'web', originPort, customDomains: [] as string[] },
            { label: routeLabel, originPort, customDomains: instance.customDomains ?? [] },
          ];
          await InstanceModel.updateOne(
            { _id: instanceId },
            {
              $set: {
                webOriginPort: originPort,
                routes,
                installedApp: {
                  slug: String(image),
                  name: appName,
                  installId,
                  routeLabel,
                  originPort,
                  installedAt: new Date(),
                },
              },
            },
          );
          await this.pushSiteRoutes(
            {
              id: instance.id,
              hostname: instance.hostname,
              nodeId: node.id,
              routes,
              webOriginPort: 80,
              customDomains: (instance as any).customDomains,
            },
            node as any,
            adapter,
            ref.externalId || instance.providerRef,
          );
        }
      }
    } catch (err) {
      this.logger.warn(
        `rebuild env/app ${instance.id}: ${err instanceof Error ? err.message : String(err)}`,
      );
      await InstanceModel.updateOne(
        { _id: instance.id },
        {
          $set: {
            status: InstanceStatus.ERROR,
            errorMessage: err instanceof Error ? err.message : String(err),
          },
        },
      );
      try {
        await this.realtime.instanceStatus(instance.id, instance.userId, InstanceStatus.ERROR);
      } catch {}
      throw err;
    }

    try {
      await this.notifications.instanceStatus(instanceId);
    } catch (err) {
      this.logger.error(`Rebuild notification failed for ${instanceId}: ${err}`);
    }
  }

  /** Push HTTP site routes (label → Hosts + origin) to the node edge. */
  private async pushSiteRoutes(
    instance: {
      id: string;
      hostname: string;
      nodeId?: string | null;
      routes?: unknown;
      webOriginPort?: number;
      customDomains?: string[];
    },
    node: { id: string; provider: string; ip?: string; ipv6?: string },
    adapter: ReturnType<AdapterRegistry['forNode']>,
    externalId?: string | null,
  ) {
    try {
      const routes = normalizeRoutes(instance.routes, {
        webOriginPort: instance.webOriginPort,
        customDomains: instance.customDomains,
      });
      await this.platformDns.syncInstance(instance, routes, node.ip, node.ipv6);
      const payload = routes.map((r) => ({
        label: r.label,
        originPort: r.originPort,
        hosts: hostsForRoute(r, instance.hostname, node.ip, node.ipv6),
      }));
      const ref = {
        instanceId: instance.id,
        nodeId: instance.nodeId ?? node.id,
        provider: node.provider,
        externalId: externalId ?? instance.id,
      };
      if (typeof adapter.setInstanceRoutes === 'function') {
        await adapter.setInstanceRoutes(ref, payload);
        return;
      }
      const web = routes.find((r) => r.label === 'web') ?? routes[0];
      await adapter.setInstanceDomains(
        ref,
        hostsForRoute(web, instance.hostname, node.ip, node.ipv6),
        web?.originPort ?? 80,
      );
    } catch (err) {
      this.logger.warn(
        `pushSiteRoutes ${instance.id}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  private async NodeById(id: string) {
    return (await NodeModel.findOne({ _id: id }).lean()) as any;
  }

  /**
   * Run a container that shares the guest's network namespace, and persist its
   * command so the node agent can replay it after the guest is stopped and
   * started again (a stopped guest comes back with a fresh netns).
   */
  private async runSharedContainer(
    node: NodeSshRecord,
    instanceId: string,
    suffix: 'postgres' | 'redis' | 'mysql',
    command: string,
  ) {
    const name = `nc-${instanceId}-${suffix}`;
    const script = `docker rm -f ${name} 2>/dev/null || true\n${command}`;
    const encoded = Buffer.from(script + '\n').toString('base64');
    const path = `/opt/nairacloud/instances/${name}.run`;
    await this.execOnNode(
      node,
      `mkdir -p /opt/nairacloud/instances && echo '${encoded}' | base64 -d > ${path} && chmod 600 ${path} && sh ${path}`,
    );
  }

  /** Run a shell script inside the guest via node SSH + docker exec. */
  private async execInGuest(node: NodeSshRecord, instanceId: string, script: string): Promise<void> {
    const container = `nc-${instanceId}`;
    await this.execOnNode(node, `docker exec ${shQuote(container)} sh -c ${shQuote(script)}`);
  }

  private async execOnNode(node: NodeSshRecord, script: string): Promise<string> {
    const encKey = this.config.get<string>('ONBOARD_ENC_KEY') || '';
    const creds = resolveNodeSshCreds(node, encKey);
    const session = new SshSession();
    try {
      await session.connect({
        host: creds.host,
        port: creds.port,
        user: creds.user,
        password: creds.password,
        privateKey: creds.privateKey,
        passphrase: creds.passphrase,
        timeoutMs: 30_000,
      });
      const result = await session.exec(`bash -c ${shQuote(script)}`, 300_000, {
        enableGroqObserver: false,
        pty: false,
      });
      if (result.code !== 0) {
        throw new Error((result.out || `exit ${result.code}`).slice(0, 500));
      }
      return result.out ?? '';
    } finally {
      session.end();
    }
  }

  /**
   * Parse an instance env file back into a map. A rebuild reads it before the
   * wipe so managed services keep the password their data volume was
   * initialized with.
   */
  private async readInstanceEnv(
    node: NodeSshRecord,
    instanceId: string,
  ): Promise<Record<string, string>> {
    let raw = '';
    try {
      raw = await this.execOnNode(
        node,
        `cat /opt/nairacloud/instances/${instanceId}.env 2>/dev/null || true`,
      );
    } catch {
      return {};
    }
    const vars: Record<string, string> = {};
    for (const line of raw.split('\n')) {
      const m = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(line);
      if (!m) continue;
      try {
        vars[m[1]] = JSON.parse(m[2]);
      } catch {
        vars[m[1]] = m[2];
      }
    }
    return vars;
  }

  /** Remove managed service containers and other per-instance runtime
   * artifacts from the node before a rebuild, so the new image starts clean
   * without port conflicts or stale containers. Best-effort: failures are
   * logged but not fatal, since createInstance (docker rm -f) still wipes the
   * guest container itself. */
  private async wipeInstanceOnNode(node: NodeSshRecord, instanceId: string): Promise<void> {
    if (!node.ip) return;
    const svcContainers = [
      // Remove the marketplace app first: it shares the guest's network
      // namespace, so it must go before the guest container is recreated.
      `nc-${instanceId}-app`,
      `nc-${instanceId}-postgres`,
      `nc-${instanceId}-redis`,
      `nc-${instanceId}-mysql`,
    ];
    const rmCmd = `docker rm -f ${svcContainers.join(' ')} 2>/dev/null || true; pkill -f '/usr/local/bin/gitea web' 2>/dev/null || true; rm -f /opt/nairacloud/instances/${instanceId}.env /opt/nairacloud/instances/nc-${instanceId}-*.run 2>/dev/null || true`;
    try {
      await this.execOnNode(node, rmCmd);
    } catch (err) {
      this.logger.warn(
        `wipeInstanceOnNode ${instanceId}: ${err instanceof Error ? err.message : err}`,
      );
    }
  }

  private async progress(instanceId: string, userId: string, step: string) {
    await this.realtime.provisioningProgress(instanceId, userId, step);
  }

  /** Resolve a ProviderAdapter for a node, honoring its persisted agentUrl/secret. */
  private adapterFor(node: {
    id: string;
    provider: string;
    agentUrl?: string | null;
    agentHmacSecret?: string | null;
  }) {
    let hmacSecret: string | undefined;
    if (node.agentHmacSecret) {
      hmacSecret = aes256GcmDecrypt(
        node.agentHmacSecret,
        this.config.get<string>('ONBOARD_ENC_KEY', ''),
      );
    }
    return this.adapters.forNode({
      id: node.id,
      provider: node.provider,
      agentUrl: node.agentUrl ?? undefined,
      hmacSecret,
    });
  }
}
