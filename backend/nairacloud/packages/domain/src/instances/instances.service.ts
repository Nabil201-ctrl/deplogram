import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import {
  ALLOWED_IMAGES,
  ALLOWED_APP_IMAGES,
  ALL_IMAGES,
  AppError,
  JOBS,
  QUEUES,
  REDIS_KEYS,
  CONSOLE_TOKEN_TTL_SECONDS,
  OTP_TTL_SECONDS,
  OTP_MAX_ATTEMPTS,
  paginationMeta,
  randomToken,
  randomPassword,
  aes256GcmEncrypt,
  aes256GcmDecrypt,
} from '@nairacloud/common';
import {
  AppModel,
  InstanceModel,
  InstanceStatus,
  InvoiceModel,
  InvoiceStatus,
  MongooseService,
  NodeModel,
  NodeStatus,
  PaymentModel,
  PlanModel,
  PlanStatus,
  SshKeyModel,
  SubscriptionModel,
  UsageMetricModel,
  UserModel,
  Role,
  PartnerProgramModel,
  type AppDependency,
} from '@nairacloud/mongoose';
import Redis from 'ioredis';
import { injectRedis } from '../redis/redis.module';
import { AdapterRegistry } from '@nairacloud/provider-adapter';
import { NotificationsService } from '../notifications/notifications.service';
import { MailService } from '../mail/mail.service';
import { PlatformDnsService } from '../platform-dns/platform-dns.service';
import { ResourceGovernorService } from '../security/resource-governor.service';

import { ReferralService } from '../referrals/referrals.service';
import { resolveRateCardPrice, wholesalePlanPrice } from '../partners/rate-card';
import { PaystackClient } from '../billing/paystack.client';
import { addMonth } from '../billing/billing-dates';
import { promises as dns } from 'dns';
import {
  hostsForRoute,
  MAX_ROUTES_PER_INSTANCE,
  newAppInstallId,
  normalizeRoutes,
  platformHostsForRoute,
  platformRouteUrl,
  publicizeRoutes,
  type SiteRoute,
  validateInstanceHostname,
  validateOriginPort,
  validateRouteLabel,
} from './site-routes';
import { marketplaceAppPort } from '../provisioning/marketplace-app-install';

/** Primary public website URL (web route on nairacloud.xyz). */
export function platformWebsiteUrl(
  hostname?: string | null,
  _nodeIp?: string | null,
): string | null {
  return platformRouteUrl('web', hostname ?? '');
}

/**
 * Names the platform generates and routes itself. Allowing a customer to
 * attach one as a *custom* domain would let a later instance claim an earlier
 * instance's public Host, so reserve both suffixes at the control plane. The
 * node edge still de-duplicates as a last line of defence.
 */
const RESERVED_SITE_SUFFIXES = ['.sslip.io', '.nairacloud.xyz'];

function reservedSiteName(host: string): boolean {
  return RESERVED_SITE_SUFFIXES.some((suffix) => host === suffix.slice(1) || host.endsWith(suffix));
}

function instanceRoutesOf(instance: {
  routes?: unknown;
  webOriginPort?: number;
  customDomains?: string[];
}): SiteRoute[] {
  return normalizeRoutes(instance.routes, {
    webOriginPort: instance.webOriginPort,
    customDomains: instance.customDomains,
  });
}

function sanitizeInstance(doc: unknown): unknown {
  const json = (doc as any)?.toJSON ? (doc as any).toJSON() : doc;
  const out = { ...(json as Record<string, unknown>) };
  delete out.rootPasswordEnc;
  delete out.rootPassword;
  delete out.envEnc;
  delete out.env;
  const installed = out.installedApp as
    { routeLabel?: string; installId?: string } | null | undefined;
  const appLabel = installed?.routeLabel || installed?.installId;
  const hostname = String(out.hostname ?? '');
  out.websiteUrl = platformWebsiteUrl(hostname);
  out.appUrl = appLabel ? platformRouteUrl(appLabel, hostname) : null;
  return out;
}

type DashboardUsage = { cpu: number; ram: number; disk: number; bandwidth: number };

const EMPTY_USAGE: DashboardUsage = { cpu: 0, ram: 0, disk: 0, bandwidth: 0 };

export type PlatformInstanceScope = {
  workspaceId: string;
  organizationId: string;
  partnerId: string;
};

/** One canonical Mongo predicate for every Deplogram-owned instance operation. */
export function platformInstanceScopeFilter(
  userId: string,
  scope: PlatformInstanceScope,
  instanceId?: string,
) {
  return {
    userId,
    ...(instanceId ? { _id: instanceId } : {}),
    platformWorkspaceId: scope.workspaceId,
    platformLegacyOrganizationId: scope.organizationId,
    partnerId: scope.partnerId,
  };
}


function usageFromMetric(m: {
  cpuPct?: number;
  ramMb?: number;
  diskGb?: number;
  networkMb?: number;
}): DashboardUsage {
  return {
    cpu: Math.round((m.cpuPct ?? 0) * 10) / 10,
    ram: Math.round(m.ramMb ?? 0),
    disk: Math.round((m.diskGb ?? 0) * 100) / 100,
    bandwidth: Math.round((m.networkMb ?? 0) * 100) / 100,
  };
}

/** Latest agent sample for dashboards: cpu % of plan, ram MB used, disk GB used. */
async function latestUsage(instanceId: string): Promise<DashboardUsage> {
  const row = await UsageMetricModel.findOne({ instanceId }).sort({ timestamp: -1 }).lean();
  return row ? usageFromMetric(row as any) : EMPTY_USAGE;
}

/** Batch variant of latestUsage: one round trip for every instance on the page. */
async function latestUsageMany(instanceIds: string[]): Promise<Map<string, DashboardUsage>> {
  const byId = new Map<string, DashboardUsage>();
  if (instanceIds.length === 0) return byId;
  const rows = await UsageMetricModel.aggregate([
    { $match: { instanceId: { $in: instanceIds } } },
    { $sort: { instanceId: 1, timestamp: -1 } },
    {
      $group: {
        _id: '$instanceId',
        cpuPct: { $first: '$cpuPct' },
        ramMb: { $first: '$ramMb' },
        diskGb: { $first: '$diskGb' },
        networkMb: { $first: '$networkMb' },
      },
    },
  ]);
  for (const row of rows) byId.set(String(row._id), usageFromMetric(row as any));
  return byId;
}

const HEARTBEAT_STALE_MS = 2 * 60_000;
const HEARTBEAT_DEAD_MS = 5 * 60_000;
const AGENT_HEALTH_TIMEOUT_MS = 2_000;

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Agent request timed out')), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

type NodeHealth = {
  status?: string | null;
  lastHeartbeatAt?: Date | string | null;
} | null;

/**
 * DB lifecycle status alone is not enough: a guest can stay RUNNING while its
 * node agent is offline. Map that to a customer-visible status for list/get.
 */
function effectiveInstanceStatus(
  lifecycleStatus: string,
  node: NodeHealth,
): InstanceStatus | string {
  const s = (lifecycleStatus || '').toUpperCase();
  if (s !== InstanceStatus.RUNNING && s !== InstanceStatus.RESTARTING) return lifecycleStatus;

  if (!node) return InstanceStatus.ERROR;

  const nodeStatus = String(node.status ?? '').toUpperCase();
  const hb = node.lastHeartbeatAt ? new Date(node.lastHeartbeatAt).getTime() : NaN;
  const age = Number.isFinite(hb) ? Date.now() - hb : Number.POSITIVE_INFINITY;

  if (
    nodeStatus === NodeStatus.OFFLINE ||
    nodeStatus === NodeStatus.FAILED ||
    age >= HEARTBEAT_DEAD_MS
  ) {
    return InstanceStatus.ERROR;
  }
  if (
    nodeStatus === NodeStatus.DEGRADED ||
    nodeStatus === NodeStatus.MAINTENANCE ||
    age >= HEARTBEAT_STALE_MS
  ) {
    return InstanceStatus.DEGRADED;
  }
  if (nodeStatus === NodeStatus.PROVISIONING) return InstanceStatus.BOOTING;
  return lifecycleStatus;
}

@Injectable()
export class InstancesService {
  private readonly logger = new Logger(InstancesService.name);

  constructor(
    private readonly db: MongooseService,
    private readonly adapters: AdapterRegistry,
    private readonly notifications: NotificationsService,
    private readonly mail: MailService,
    private readonly paystack: PaystackClient,
    private readonly config: ConfigService,
    @injectRedis() private readonly redis: Redis,
    @InjectQueue(QUEUES.PROVISIONING) private readonly provisioning: Queue,
    private readonly governor: ResourceGovernorService,
    private readonly referrals: ReferralService,
    private readonly platformDns: PlatformDnsService,
  ) {}

  async create(
    userId: string,
    orgId: string,
    dto: {
      planId: string;
      hostname?: string;
      image: string;
      imageType?: 'os' | 'app';
      region?: string;
      sshKeyId?: string;
      authMethod?: 'ssh-key' | 'password';
      rootPassword?: string;
      payWith?: 'checkout';
      env?: Record<string, string>;
      managedServices?: string[];
    },
    platformScope?: PlatformInstanceScope,
  ) {
    if (!ALL_IMAGES.includes(dto.image as (typeof ALL_IMAGES)[number])) {
      throw new AppError('INVALID_IMAGE', 'Image is not supported', 400);
    }

    if (
      dto.imageType === 'app' &&
      !ALLOWED_APP_IMAGES.includes(dto.image as (typeof ALLOWED_APP_IMAGES)[number])
    ) {
      throw new AppError(
        'INVALID_IMAGE_TYPE',
        'Image must be an app image when imageType is "app"',
        400,
      );
    }
    if (
      dto.imageType === 'os' &&
      ALLOWED_APP_IMAGES.includes(dto.image as (typeof ALLOWED_APP_IMAGES)[number])
    ) {
      throw new AppError(
        'INVALID_IMAGE_TYPE',
        'Image must be an OS image when imageType is "os"',
        400,
      );
    }
    const plan = await PlanModel.findOne({ _id: dto.planId });
    if (!plan || plan.status === PlanStatus.DISABLED) {
      throw new AppError('PLAN_UNAVAILABLE', 'Plan is not available', 400);
    }

    // Marketplace apps may declare dependencies + env secrets; resolve before create.
    const appDoc =
      dto.imageType === 'app'
        ? ((await AppModel.findOne({ slug: dto.image }).lean()) as {
            name?: string;
            defaultPort?: number;
            dependencies?: AppDependency[];
            envVars?: Array<{ key: string; required: boolean }>;
          } | null)
        : null;
    const resolvedEnv = this.resolveInstanceEnv(
      {
        dependencies: (appDoc?.dependencies ?? []) as AppDependency[],
        envVars: appDoc?.envVars ?? [],
      },
      { env: dto.env, managedServices: dto.managedServices },
    );

    // Layer 11 — resource abuse protection: per-org quota + plan cap/ceilings.
    await this.governor.validateProvision(userId, platformScope?.organizationId ?? orgId, {
      cpu: plan.cpu,
      ramMb: plan.ramMb,
      storageGb: plan.storageGb,
      capSet: (plan as any).capSet ?? 'minimal',
      portMappings: (plan as any).portMappings,
    });

    // Detect partner provisioning: a PARTNER user passes the partner program
    // id as orgId. Partners get wholesale pricing, skip per-instance payment
    // gates, and instances are billed to the partner in bulk.
    const user = (await UserModel.findOne({ _id: userId })
      .select({ role: 1 })
      .lean()) as unknown as { role?: string } | null;
    let partnerProgram = null;
    if (user?.role === Role.PARTNER && orgId) {
      partnerProgram = await PartnerProgramModel.findOne({ _id: orgId, isActive: true }).lean();
      if (!partnerProgram) {
        throw new AppError('PARTNER_PROGRAM_NOT_FOUND', 'Partner program not found', 404);
      }
    }

    if (platformScope && !partnerProgram) {
      throw new AppError('PLATFORM_BILLING_UNAVAILABLE', 'Deplogram platform billing principal is not configured.', 503);
    }

    const authMethod = dto.authMethod ?? 'ssh-key';
    let ssh = null;
    let rootPassword: string | undefined;
    let rootPasswordEnc: string | undefined;

    // SSH keys and root passwords are completely separate auth entities.
    // Choosing one never touches the other: password auth stores no SSH key,
    // and SSH-key auth stores no root password. They are mutually exclusive.
    if (authMethod === 'password') {
      rootPassword =
        dto.rootPassword && dto.rootPassword.length >= 8 ? dto.rootPassword : randomPassword();
      const encKey = this.config.get<string>('ONBOARD_ENC_KEY') || '';
      if (!encKey) throw new AppError('NOT_CONFIGURED', 'Credential encryption key not set', 500);
      rootPasswordEnc = aes256GcmEncrypt(rootPassword, encKey);
    } else {
      rootPasswordEnc = undefined;
      if (!dto.sshKeyId) {
        throw new AppError(
          'SSH_KEY_REQUIRED',
          'An SSH key is required when authMethod is ssh-key',
          400,
        );
      }
      ssh = await SshKeyModel.findOne({ _id: dto.sshKeyId, userId });
      if (!ssh) throw new AppError('NOT_FOUND', 'SSH key not found', 404);
    }

    const hostname = dto.hostname ?? `vm-${randomToken(4)}`;
    const reservedHostname = validateInstanceHostname(hostname);
    if (reservedHostname) {
      throw new AppError('HOSTNAME_RESERVED', reservedHostname, 400);
    }
    const clash = await InstanceModel.findOne({ hostname, deletedAt: null });
    if (clash) throw new AppError('HOSTNAME_TAKEN', 'Hostname already in use', 409);
    const envFields = {
      envEnc: resolvedEnv.envEnc,
      managedServices: resolvedEnv.managedServices,
      monthlyExtraUsd: resolvedEnv.monthlyExtraUsd,
    };

    // Apps install into the cluster: main site stays hostname.nairacloud.xyz;
    // the app gets a short-id URL `{installId}-{hostname}.nairacloud.xyz`.
    let installedAppFields: Record<string, unknown> = { installedApp: null };
    let createRoutes: SiteRoute[] = [{ label: 'web', originPort: 80, customDomains: [] }];
    if (dto.imageType === 'app') {
      const installId = newAppInstallId();
      const originPort = marketplaceAppPort(dto.image) || appDoc?.defaultPort || 80;
      const appName = appDoc?.name ?? dto.image;
      createRoutes = [
        { label: 'web', originPort: 80, customDomains: [] },
        { label: installId, originPort, customDomains: [] },
      ];
      installedAppFields = {
        installedApp: {
          slug: dto.image,
          name: appName,
          installId,
          routeLabel: installId,
          originPort,
          installedAt: null,
        },
        // Cluster main site stays on :80 until the customer points it elsewhere.
        webOriginPort: 80,
        routes: createRoutes,
      };
    }
    await this.assertPlatformHostsAvailable(null, hostname, createRoutes);

    // Partner provisioning: hosting platforms provision instances on our
    // infrastructure for their customers. Wholesale pricing applies, there is
    // no per-instance payment gate — the platform is billed in bulk via
    // partner invoices. The instance is linked to the partner via partnerId.
    if (partnerProgram) {
      const pp = partnerProgram as any;
      const rateCardPrice = resolveRateCardPrice(pp.rateCard, plan.slug);
      const effectivePrice = rateCardPrice ?? wholesalePlanPrice(plan.priceNgn, pp.wholesaleDiscount);
      const instance = await InstanceModel.create({
        userId,
        organizationId: platformScope?.organizationId ?? orgId,
        partnerId: orgId,
        ...(platformScope ? {
          platformWorkspaceId: platformScope.workspaceId,
          platformLegacyOrganizationId: platformScope.organizationId,
        } : {}),
        planId: plan.id,
        hostname,
        image: dto.image,
        sshKeyId: ssh?.id ?? null,
        authMethod,
        rootPasswordEnc,
        ...envFields,
        ...installedAppFields,
        status: InstanceStatus.CREATING,
      });
      await this.provisioning.add(
        JOBS.PROVISION_INSTANCE,
        { instanceId: instance.id },
        { attempts: 3, backoff: { type: 'exponential', delay: 2000 } },
      );
      return {
        instance: sanitizeInstance(instance),
        next: {
          action: 'provisioning' as const,
          message: `Partner instance — provisioning started (${Math.round(effectivePrice)} NGN wholesale)`,
        },
        partnerId: orgId,
        effectivePrice: Math.round(effectivePrice),
      };
    }

    const payWith = dto.payWith ?? 'checkout';

    if (plan.priceNgn === 0) {
      const instance = await InstanceModel.create({
        userId,
        organizationId: orgId,
        planId: plan.id,
        hostname,
        image: dto.image,
        sshKeyId: ssh?.id ?? null,
        authMethod,
        rootPasswordEnc,
        ...envFields,
        ...installedAppFields,
        status: InstanceStatus.CREATING,
      });
      await this.provisioning.add(
        JOBS.PROVISION_INSTANCE,
        { instanceId: instance.id },
        { attempts: 3, backoff: { type: 'exponential', delay: 2000 } },
      );
      return {
        instance: sanitizeInstance(instance),
        next: { action: 'provisioning' as const, message: 'Free plan — provisioning started' },
      };
    }

    if (payWith === 'checkout') {
      const instance = await InstanceModel.create({
        userId,
        organizationId: orgId,
        planId: plan.id,
        hostname,
        image: dto.image,
        sshKeyId: ssh?.id ?? null,
        authMethod,
        rootPasswordEnc,
        ...envFields,
        ...installedAppFields,
        status: InstanceStatus.CREATING,
      });
      return {
        instance: sanitizeInstance(instance),
        next: {
          action: 'checkout' as const,
          message: 'Complete Paystack checkout to provision this instance',
          instanceId: instance.id,
        },
      };
    }
  }


  /** Signed Deplogram-only entry points. The caller has already resolved the
   * immutable workspace/legacy-organization mapping at its own API boundary. */
  async createForPlatform(
    userId: string,
    partnerProgramId: string,
    scope: PlatformInstanceScope,
    dto: {
      planId: string;
      hostname?: string;
      image: string;
      imageType?: 'os' | 'app';
      region?: string;
      rootPassword?: string;
      env?: Record<string, string>;
      managedServices?: string[];
    },
  ) {
    if (partnerProgramId !== scope.partnerId) {
      throw new AppError('PLATFORM_BILLING_UNAVAILABLE', 'Workspace billing principal does not match the configured platform partner.', 503);
    }
    return this.create(
      userId,
      partnerProgramId,
      { ...dto, authMethod: 'password' },
      scope,
    );
  }

  async listForPlatform(
    userId: string,
    scope: { workspaceId: string; organizationId: string; partnerId: string },
    page: number,
    limit: number,
  ) {
    return this.list(userId, page, limit, scope);
  }

  async getForPlatform(
    userId: string,
    scope: { workspaceId: string; organizationId: string; partnerId: string },
    id: string,
  ) {
    return this.get(userId, id, undefined, { platformScope: scope });
  }

  async actionForPlatform(
    userId: string,
    scope: { workspaceId: string; organizationId: string; partnerId: string },
    id: string,
    action: 'START' | 'STOP' | 'REBOOT',
  ) {
    const allowed =
      action === 'START'
        ? [InstanceStatus.STOPPED, InstanceStatus.ERROR, InstanceStatus.DEGRADED, InstanceStatus.STOPPING]
        : [InstanceStatus.RUNNING];
    const instance = await this.requireRunningCapable(userId, id, undefined, allowed, scope);
    const operation = action === 'START' ? 'start' : action === 'STOP' ? 'stop' : 'restart';
    const next = action === 'STOP' ? InstanceStatus.STOPPED : InstanceStatus.RUNNING;
    await this.lifecycle(instance, operation, next);
    return { message: action === 'REBOOT' ? 'Restart requested' : `${action[0]}${action.slice(1).toLowerCase()} requested`, id };
  }

  async removeForPlatform(
    userId: string,
    scope: { workspaceId: string; organizationId: string; partnerId: string },
    id: string,
  ) {
    const filter = {
      ...platformInstanceScopeFilter(userId, scope, id),
      deletedAt: null,
    };
    const instance = await InstanceModel.findOne(filter);
    if (!instance) throw new AppError('NOT_FOUND', 'Instance not found', 404);
    if (instance.status === InstanceStatus.DELETED || instance.status === InstanceStatus.DELETING) {
      throw new AppError('ALREADY_DELETED', 'Instance is already deleted or being deleted', 409);
    }
    const updated = await InstanceModel.updateOne(
      { ...filter, status: instance.status },
      { $set: { status: InstanceStatus.DELETING } },
    );
    if (updated.modifiedCount !== 1) {
      throw new AppError('INVALID_STATE', 'Instance state changed; refresh and try again.', 409);
    }
    await this.provisioning.add(
      JOBS.DELETE_INSTANCE,
      { instanceId: id },
      { attempts: 3, backoff: { type: 'exponential', delay: 2000 } },
    );
    return { message: 'Deletion queued', id };
  }

  async list(
    userId: string,
    page: number,
    limit: number,
    platformScope?: PlatformInstanceScope,
  ) {
    const where = {
      ...(platformScope
        ? platformInstanceScopeFilter(userId, platformScope)
        : { userId }),
      deletedAt: null,
      status: { $ne: InstanceStatus.DELETED },
    };
    const [total, rows] = await Promise.all([
      InstanceModel.countDocuments(where),
      InstanceModel.find(where)
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit),
    ]);
    const planIds = [...new Set(rows.map((i) => i.planId).filter(Boolean))];
    const nodeIds = [...new Set(rows.map((i) => i.nodeId).filter(Boolean))];
    const [plans, nodes, usageById] = await Promise.all([
      planIds.length ? PlanModel.find({ _id: { $in: planIds } }) : [],
      nodeIds.length
        ? NodeModel.find({ _id: { $in: nodeIds } }).select({
            name: 1,
            region: 1,
            provider: 1,
            ip: 1,
            ipv6: 1,
            status: 1,
            lastHeartbeatAt: 1,
          })
        : [],
      latestUsageMany(rows.map((i) => i.id)),
    ]);
    const planById = new Map(plans.map((p) => [p.id, p]));
    const nodeById = new Map(nodes.map((n) => [n.id, n]));
    const items = rows.map((i) => {
      const plan = planById.get(i.planId);
      const node = i.nodeId ? nodeById.get(i.nodeId) : null;
      const usage = usageById.get(i.id) ?? EMPTY_USAGE;
      const row = i.toJSON() as any;
      delete row.rootPasswordEnc;
      delete row.envEnc;
      delete row.env;
      const lifecycleStatus = row.status as string;
      const displayStatus = effectiveInstanceStatus(lifecycleStatus, node);
      const routes = publicizeRoutes(instanceRoutesOf(row), row.hostname, node?.ip, node?.ipv6);
      const web = routes.find((r) => r.label === 'web') ?? routes[0];
      const appLabel = row.installedApp?.routeLabel || row.installedApp?.installId;
      const appRoute = appLabel ? routes.find((r) => r.label === appLabel) : undefined;
      return {
        ...row,
        // Prefer node public IP for SSH; container bridge IPs are not reachable.
        ip: node?.ip ?? row.ip ?? null,
        os: row.image,
        status: displayStatus,
        lifecycleStatus,
        routes,
        webOriginPort: web?.originPort ?? 80,
        websiteUrl: web?.url || platformWebsiteUrl(row.hostname, node?.ip),
        appUrl: appRoute?.url || (appLabel ? platformRouteUrl(appLabel, row.hostname) : null),
        node: {
          ip: node?.ip ?? null,
          ipv6: node?.ipv6 ?? null,
        },
        plan: plan?.toJSON() ?? null,
        usage,
      };
    });
    return { items, meta: paginationMeta(page, limit, total) };
  }

  async get(
    userId: string,
    id: string,
    role?: string,
    opts?: { revealSecrets?: boolean; platformScope?: PlatformInstanceScope },
  ) {
    const instance = await InstanceModel.findOne(
      opts?.platformScope
        ? { ...platformInstanceScopeFilter(userId, opts.platformScope, id), deletedAt: null }
        : { _id: id },
    );
    if (!instance || instance.deletedAt) throw new AppError('NOT_FOUND', 'Instance not found', 404);
    if (opts?.platformScope && (
      instance.platformWorkspaceId !== opts.platformScope.workspaceId ||
      instance.platformLegacyOrganizationId !== opts.platformScope.organizationId ||
      instance.partnerId !== opts.platformScope.partnerId
    )) {
      throw new AppError('NOT_FOUND', 'Instance not found', 404);
    }
    if (instance.userId !== userId && role !== 'ADMIN' && role !== 'SUPPORT') {
      throw new AppError('NOT_FOUND', 'Instance not found', 404);
    }
    const [plan, node, subscription, usage] = await Promise.all([
      PlanModel.findOne({ _id: instance.planId }),
      instance.nodeId ? NodeModel.findOne({ _id: instance.nodeId }) : null,
      SubscriptionModel.findOne({ instanceId: instance.id, status: { $ne: 'CANCELLED' } }),
      latestUsage(instance.id),
    ]);
    const json = instance.toJSON() as any;
    // Root passwords stay encrypted server-side. Owners reset via recovery OTP —
    // never return plaintext on GET (opts.revealSecrets ignored for passwords).
    delete json.rootPasswordEnc;
    delete json.rootPassword;
    delete json.envEnc;
    delete json.env;
    const lifecycleStatus = instance.status as string;
    const displayStatus = effectiveInstanceStatus(lifecycleStatus, node);
    const uptimeSeconds =
      displayStatus === InstanceStatus.RUNNING && instance.updatedAt
        ? Math.max(0, Math.floor((Date.now() - new Date(instance.updatedAt).getTime()) / 1000))
        : null;
    // Best-effort runtime health from the node agent: real image tag,
    // real SSH port, real container status. Falls back to DB values when the
    // agent is unreachable so the panel never shows stale data.
    let actualImage: string | undefined;
    let containerStatus: string | undefined;
    let actualSshPort: number | undefined;
    if (node && instance.providerRef) {
      try {
        const hmacSecret = node.agentHmacSecret
          ? aes256GcmDecrypt(node.agentHmacSecret, this.config.get<string>('ONBOARD_ENC_KEY', ''))
          : undefined;
        const adapter = this.adapters.forNode({
          id: String(node.id),
          provider: node.provider,
          agentUrl: node.agentUrl ?? undefined,
          hmacSecret,
        });
        const health = await withTimeout(
          adapter.getInstanceHealth({
            instanceId: String(instance.id),
            nodeId: String(node.id),
            provider: node.provider,
            externalId: instance.providerRef,
          }),
          AGENT_HEALTH_TIMEOUT_MS,
        );
        if (health.image) actualImage = health.image;
        if (health.sshPort) actualSshPort = health.sshPort;
        containerStatus = health.status;
        // Trust the agent's running flag over the DB lifecycle status when they
        // disagree: a container can be dead while the DB still says RUNNING.
        if (!health.running && displayStatus === InstanceStatus.RUNNING) {
          containerStatus = 'down';
        }
      } catch {
        /* agent unreachable — fall back to DB values below */
      }
    }
    return {
      ...json,
      // Prefer node public IP for SSH/connection; container bridge IPs are not reachable.
      ip: node?.ip ?? json.ip ?? null,
      os: actualImage ?? json.image,
      status: displayStatus,
      lifecycleStatus,
      actualImage,
      actualSshPort: actualSshPort ?? json.sshPort,
      containerStatus,
      uptimeSeconds,
      node: {
        ip: node?.ip ?? null,
        ipv6: node?.ipv6 ?? null,
      },
      routes: publicizeRoutes(instanceRoutesOf(json as any), json.hostname, node?.ip, node?.ipv6),
      webOriginPort: (() => {
        const routes = instanceRoutesOf(json as any);
        const web = routes.find((r) => r.label === 'web') ?? routes[0];
        return web?.originPort ?? 80;
      })(),
      websiteUrl: (() => {
        const routes = publicizeRoutes(
          instanceRoutesOf(json as any),
          json.hostname,
          node?.ip,
          node?.ipv6,
        );
        const web = routes.find((r) => r.label === 'web') ?? routes[0];
        return web?.url || platformWebsiteUrl(json.hostname, node?.ip);
      })(),
      appUrl: (() => {
        const appLabel = json.installedApp?.routeLabel || json.installedApp?.installId;
        if (!appLabel) return null;
        const routes = publicizeRoutes(
          instanceRoutesOf(json as any),
          json.hostname,
          node?.ip,
          node?.ipv6,
        );
        const appRoute = routes.find((r) => r.label === appLabel);
        return appRoute?.url || platformRouteUrl(appLabel, json.hostname);
      })(),
      plan: plan?.toJSON() ?? null,
      subscription: subscription?.toJSON() ?? null,
      usage,
    };
  }

  /** Lightweight availability probe for the deploy wizard's live hostname check. */
  async checkHostnameAvailable(hostname: string): Promise<{ available: boolean; reason?: string }> {
    const reserved = validateInstanceHostname(hostname);
    if (reserved) return { available: false, reason: reserved };
    const clash = await InstanceModel.findOne({ hostname, deletedAt: null })
      .select({ hostname: 1 })
      .lean();
    if (clash) return { available: false, reason: 'Hostname already in use' };
    return { available: true };
  }

  async start(userId: string, id: string, role?: string) {
    const instance = await this.requireRunningCapable(userId, id, role, [
      InstanceStatus.STOPPED,
      InstanceStatus.ERROR,
      InstanceStatus.DEGRADED,
      InstanceStatus.STOPPING,
    ]);
    await this.lifecycle(instance, 'start', InstanceStatus.RUNNING);
    return { message: 'Start requested', id };
  }

  async stop(userId: string, id: string, role?: string) {
    const instance = await this.requireRunningCapable(userId, id, role, [InstanceStatus.RUNNING]);
    await this.lifecycle(instance, 'stop', InstanceStatus.STOPPED);
    return { message: 'Stop requested', id };
  }

  async restart(userId: string, id: string, role?: string) {
    const instance = await this.requireRunningCapable(userId, id, role, [InstanceStatus.RUNNING]);
    await this.lifecycle(instance, 'restart', InstanceStatus.RUNNING);
    return { message: 'Restart requested', id };
  }

  async rebuild(
    userId: string,
    id: string,
    image: string,
    role?: string,
    authMethod?: 'ssh-key' | 'password',
    rootPassword?: string,
    sshKeyId?: string,
    env?: Record<string, string>,
    managedServices?: string[],
  ) {
    const instance = await this.requireRunningCapable(userId, id, role, [
      InstanceStatus.RUNNING,
      InstanceStatus.STOPPED,
      InstanceStatus.ERROR,
      InstanceStatus.DEGRADED,
      InstanceStatus.STOPPING,
      InstanceStatus.REBUILDING,
    ]);

    // Apply auth-method changes before queueing so the provisioning job picks
    // up the new SSH key / root password. A REBUILD re-images the instance, so
    // switching auth method here is safe and expected.
    const updateFields: Record<string, unknown> = { status: InstanceStatus.REBUILDING, image };
    // Reset installed-app metadata when the image changes so the new app
    // (or a plain OS) is reflected in routes/sites.
    const isApp = (ALLOWED_APP_IMAGES as readonly string[]).includes(image);
    if (isApp) {
      const installId = newAppInstallId();
      const originPort = marketplaceAppPort(image) || 80;
      updateFields.installedApp = {
        slug: image,
        name: image,
        installId,
        routeLabel: installId,
        originPort,
        installedAt: null,
      };
      updateFields.routes = [
        { label: 'web', originPort, customDomains: [] },
        { label: installId, originPort, customDomains: instance.customDomains ?? [] },
      ];
      updateFields.webOriginPort = originPort;

      // Resolve app secrets + managed deps for the rebuild. The app doc is
      // loaded from the catalog so required deps are enforced and secrets are
      // encrypted before being queued for the provisioning job.
      const appDoc = (await AppModel.findOne({ slug: image }).lean()) as {
        dependencies?: AppDependency[];
        envVars?: Array<{ key: string; required: boolean }>;
      } | null;
      const resolvedEnv = this.resolveInstanceEnv(
        {
          dependencies: (appDoc?.dependencies ?? []) as AppDependency[],
          envVars: appDoc?.envVars ?? [],
        },
        { env, managedServices },
      );
      updateFields.envEnc = resolvedEnv.envEnc;
      updateFields.managedServices = resolvedEnv.managedServices;
    } else {
      updateFields.installedApp = null;
      updateFields.routes = [{ label: 'web', originPort: 80, customDomains: [] }];
      updateFields.webOriginPort = 80;
    }
    if (authMethod !== undefined && authMethod !== instance.authMethod) {
      updateFields.authMethod = authMethod;
      if (authMethod === 'ssh-key') {
        if (!sshKeyId)
          throw new AppError('BAD_REQUEST', 'SSH key is required for ssh-key auth', 400);
        const key = await SshKeyModel.findOne({ _id: sshKeyId, userId });
        if (!key) throw new AppError('NOT_FOUND', 'SSH key not found', 404);
        updateFields.sshKeyId = key.id;
        updateFields.rootPasswordEnc = undefined;
      } else {
        const encKey = this.config.get<string>('ONBOARD_ENC_KEY') || '';
        const pass = rootPassword || randomPassword();
        updateFields.rootPasswordEnc = encKey ? aes256GcmEncrypt(pass, encKey) : undefined;
        updateFields.sshKeyId = undefined;
      }
    } else if (authMethod === undefined) {
      // Keep existing auth method but allow key/password override.
      if (sshKeyId) {
        const key = await SshKeyModel.findOne({ _id: sshKeyId, userId });
        if (!key) throw new AppError('NOT_FOUND', 'SSH key not found', 404);
        updateFields.sshKeyId = key.id;
        updateFields.rootPasswordEnc = undefined;
      }
      if (rootPassword && instance.authMethod === 'password') {
        const encKey = this.config.get<string>('ONBOARD_ENC_KEY') || '';
        updateFields.rootPasswordEnc = encKey ? aes256GcmEncrypt(rootPassword, encKey) : undefined;
      }
    }
    await InstanceModel.updateOne(
      { _id: id },
      { $set: { ...updateFields, updatedAt: new Date() } },
    );

    // Notify the user that rebuild has started (status REBUILDING).
    try {
      await this.notifications.instanceStatus(id);
    } catch (err) {
      this.logger.error(`Rebuild-start notification failed for ${id}: ${err}`);
    }

    await this.provisioning.add(
      JOBS.REBUILD_INSTANCE,
      {
        instanceId: id,
        image,
        authMethod: updateFields.authMethod ?? instance.authMethod,
        rootPassword,
        sshKeyId: updateFields.sshKeyId ?? instance.sshKeyId,
        env: updateFields.envEnc ?? instance.envEnc ?? {},
        managedServices: updateFields.managedServices ?? instance.managedServices ?? [],
      },
      { attempts: 3, backoff: { type: 'exponential', delay: 2000 } },
    );
    return { message: 'Rebuild queued', id };
  }

  async action(
    userId: string,
    id: string,
    action: 'START' | 'STOP' | 'REBOOT' | 'REBUILD',
    role?: string,
    image?: string,
    authMethod?: 'ssh-key' | 'password',
    rootPassword?: string,
    sshKeyId?: string,
    env?: Record<string, string>,
    managedServices?: string[],
  ) {
    switch (action) {
      case 'START':
        return this.start(userId, id, role);
      case 'STOP':
        return this.stop(userId, id, role);
      case 'REBOOT':
        return this.restart(userId, id, role);
      case 'REBUILD':
        return this.rebuild(
          userId,
          id,
          image ?? 'ubuntu-24.04',
          role,
          authMethod,
          rootPassword,
          sshKeyId,
          env,
          managedServices,
        );
      default:
        throw new AppError('INVALID_ACTION', `Unknown action: ${action}`, 400);
    }
  }

  async patch(
    userId: string,
    id: string,
    patch: { hostname?: string; autoRenew?: boolean },
    role?: string,
  ) {
    const instance = await this.get(userId, id, role);
    const data: { hostname?: string; autoRenew?: boolean } = {};
    if (patch.hostname !== undefined) {
      if (patch.hostname.length < 3 || patch.hostname.length > 32) {
        throw new AppError('INVALID_HOSTNAME', 'Hostname must be 3–32 chars', 400);
      }
      if (!/^[a-z0-9]([a-z0-9-]{0,30}[a-z0-9])?$/.test(patch.hostname)) {
        throw new AppError(
          'INVALID_HOSTNAME',
          'Hostname must be lowercase alphanumeric and dashes',
          400,
        );
      }
      const reservedHostname = validateInstanceHostname(patch.hostname);
      if (reservedHostname) {
        throw new AppError('HOSTNAME_RESERVED', reservedHostname, 400);
      }
      const clash = await InstanceModel.findOne({ hostname: patch.hostname, deletedAt: null });
      if (clash && clash.id !== id) {
        throw new AppError('HOSTNAME_TAKEN', 'Hostname already in use', 409);
      }
      await this.assertPlatformHostsAvailable(
        id,
        patch.hostname,
        instanceRoutesOf(instance as any),
      );
      data.hostname = patch.hostname;
    }
    if (patch.autoRenew !== undefined) {
      data.autoRenew = patch.autoRenew;
    }
    if (Object.keys(data).length === 0) {
      throw new AppError('BAD_REQUEST', 'No updatable fields provided', 400);
    }
    const updated = await InstanceModel.findOneAndUpdate(
      { _id: id },
      { $set: data, $setOnInsert: {} },
      { new: true },
    );
    if (updated && data.hostname && data.hostname !== instance.hostname) {
      const routes = instanceRoutesOf(updated as any);
      const node = await this.fullNodeFor(updated as any);
      if (node) {
        await this.platformDns.syncInstance(
          { id, hostname: data.hostname },
          routes,
          node.ip,
          node.ipv6,
          routes,
          instance.hostname,
        );
        try {
          await this.pushInstanceRoutes(
            {
              id,
              hostname: data.hostname,
              nodeId: updated.nodeId ?? instance.nodeId,
              providerRef: updated.providerRef ?? instance.providerRef,
            },
            node,
            routes,
          );
        } catch (err) {
          this.logger.warn(
            `patch ${id}: hostname route push failed (${err instanceof Error ? err.message : String(err)})`,
          );
        }
      }
    }
    return {
      message: 'Instance updated',
      instance: updated
        ? {
            ...(sanitizeInstance(updated) as Record<string, unknown>),
            plan: (await PlanModel.findOne({ _id: updated.planId }))?.toJSON() ?? null,
          }
        : null,
    };
  }

  /**
   * Remove the marketplace app and return an empty cluster on the same plan.
   * Main site `{hostname}.nairacloud.xyz` stays; the short-id app URL goes away.
   */
  async uninstallApp(userId: string, id: string, role?: string) {
    const instance = await InstanceModel.findOne({ _id: id, deletedAt: null });
    if (!instance) throw new AppError('NOT_FOUND', 'Instance not found', 404);
    if (instance.userId !== userId && role !== 'ADMIN' && role !== 'SUPPORT') {
      throw new AppError('NOT_FOUND', 'Instance not found', 404);
    }
    const installed = (instance as any).installedApp as {
      routeLabel?: string;
      installId?: string;
      slug?: string;
    } | null;
    if (!installed?.installId && !installed?.routeLabel) {
      throw new AppError('NO_APP', 'This cluster has no app installed', 400);
    }
    const appLabel = installed.routeLabel || installed.installId!;
    const routes = instanceRoutesOf(instance as any).filter((r) => r.label !== appLabel);
    if (!routes.some((r) => r.label === 'web')) {
      routes.unshift({ label: 'web', originPort: 80, customDomains: [] });
    } else {
      for (const r of routes) {
        if (r.label === 'web') r.originPort = 80;
      }
    }

    await InstanceModel.updateOne(
      { _id: id },
      {
        $set: {
          installedApp: null,
          image: 'ubuntu-24.04',
          webOriginPort: 80,
          routes,
          envEnc: {},
          managedServices: [],
          monthlyExtraUsd: 0,
          updatedAt: new Date(),
        },
      },
    );

    const refreshed = await InstanceModel.findById(id);
    const node = refreshed ? await this.fullNodeFor(refreshed as any) : null;
    if (refreshed && node) {
      try {
        await this.pushInstanceRoutes(
          {
            id,
            hostname: refreshed.hostname,
            nodeId: refreshed.nodeId,
            providerRef: refreshed.providerRef,
          },
          node,
          routes,
        );
      } catch (err) {
        this.logger.warn(
          `uninstallApp ${id}: route push failed (${err instanceof Error ? err.message : String(err)})`,
        );
      }
    }

    return {
      message: 'App removed — cluster is empty on the same plan',
      instance: await this.get(userId, id, role),
    };
  }

  /**
   * Upgrade the cluster to a larger ACTIVE plan. Same-plan uninstall stays free;
   * moving up switches the plan, with the price difference billed on the next
   * renewal.
   */
  async upgradePlan(userId: string, id: string, planId: string, role?: string) {
    if (!planId?.trim()) {
      throw new AppError('BAD_REQUEST', 'planId is required', 400);
    }
    const instance = await InstanceModel.findOne({ _id: id, deletedAt: null });
    if (!instance) throw new AppError('NOT_FOUND', 'Instance not found', 404);
    if (instance.userId !== userId && role !== 'ADMIN' && role !== 'SUPPORT') {
      throw new AppError('NOT_FOUND', 'Instance not found', 404);
    }
    if (String(instance.planId) === String(planId)) {
      throw new AppError('SAME_PLAN', 'Cluster is already on this plan', 400);
    }
    const [current, next] = await Promise.all([
      PlanModel.findOne({ _id: instance.planId }),
      PlanModel.findOne({ _id: planId }),
    ]);
    if (!next || next.status === PlanStatus.DISABLED) {
      throw new AppError('PLAN_UNAVAILABLE', 'Target plan is not available', 400);
    }
    if (!current) throw new AppError('NOT_FOUND', 'Current plan not found', 404);

    const isUpgrade =
      next.ramMb > current.ramMb ||
      next.cpu > current.cpu ||
      next.storageGb > current.storageGb ||
      next.priceNgn > current.priceNgn;
    if (!isUpgrade) {
      throw new AppError(
        'NOT_AN_UPGRADE',
        'Choose a larger plan (more CPU, RAM, disk, or price). Downgrades are not supported here.',
        400,
      );
    }

    const delta = Math.max(0, (next.priceNgn ?? 0) - (current.priceNgn ?? 0));

    await InstanceModel.updateOne(
      { _id: id },
      { $set: { planId: next.id, updatedAt: new Date() } },
    );
    await SubscriptionModel.updateMany(
      { instanceId: id, status: { $in: ['ACTIVE', 'GRACE'] } },
      { $set: { planId: next.id, updatedAt: new Date() } },
    );

    return {
      message: `Upgraded to ${next.name}`,
      deltaNgn: delta,
      instance: await this.get(userId, id, role),
    };
  }

  async remove(userId: string, id: string, role?: string) {
    const instance = await this.get(userId, id, role);
    if (instance.status === InstanceStatus.DELETED) {
      throw new AppError('ALREADY_DELETED', 'Instance already deleted', 409);
    }
    await InstanceModel.updateOne({ _id: id }, { $set: { status: InstanceStatus.DELETING } });
    await this.provisioning.add(
      JOBS.DELETE_INSTANCE,
      { instanceId: id },
      { attempts: 3, backoff: { type: 'exponential', delay: 2000 } },
    );
    return { message: 'Deletion queued', id };
  }

  private async ownedInstance(userId: string, id: string, role?: string) {
    const instance = await InstanceModel.findOne({ _id: id });
    if (!instance || instance.deletedAt) {
      throw new AppError('NOT_FOUND', 'Instance not found', 404);
    }
    if (instance.userId !== userId && role !== 'ADMIN' && role !== 'SUPPORT') {
      throw new AppError('NOT_FOUND', 'Instance not found', 404);
    }
    return instance;
  }

  async metrics(userId: string, id: string, range: '1h' | '24h' | '7d', role?: string) {
    await this.ownedInstance(userId, id, role);
    const hours = range === '1h' ? 1 : range === '24h' ? 24 : 168;
    const since = new Date(Date.now() - hours * 3600 * 1000);
    const points = await UsageMetricModel.find({
      instanceId: id,
      timestamp: { $gte: since },
    })
      .sort({ timestamp: 1 })
      .limit(2000);
    // Downsample server-side so the frontend never receives more than ~80
    // samples per series. Keeps the payload small (few KB instead of hundreds
    // of KB) and avoids client-side downsampling work on every render.
    return { range, points: downsampleMetricPoints(points, 80) };
  }

  /**
   * Live health of one instance: container running + nested Docker services
   * (compose apps inside shared DinD). Used by the usage health panel.
   */
  async health(userId: string, id: string, role?: string) {
    const instance = await this.ownedInstance(userId, id, role);
    try {
      return await this.probeInstanceHealth(instance as any);
    } catch (err) {
      return {
        instanceId: id,
        status: 'down' as const,
        running: false,
        dockerAvailable: false,
        services: [],
        runningServices: 0,
        totalServices: 0,
        checkedAt: Date.now(),
        message: (err as Error).message || 'health probe failed',
      };
    }
  }

  /**
   * Fleet health for every non-deleted instance owned by the user.
   */
  async fleetHealth(userId: string) {
    const instances = await InstanceModel.find({
      userId,
      deletedAt: null,
      status: { $ne: InstanceStatus.DELETED },
    }).lean();

    const nodeIds = [...new Set(instances.map((i) => String(i.nodeId ?? '')).filter(Boolean))];
    const nodes = nodeIds.length ? await NodeModel.find({ _id: { $in: nodeIds } }).lean() : [];
    const nodeById = new Map(nodes.map((n) => [String((n as any).id ?? (n as any)._id), n]));

    const results = await Promise.all(
      instances.map(async (inst) => {
        const node = nodeById.get(String(inst.nodeId ?? ''));
        try {
          const probe = await this.probeInstanceHealth({ ...(inst as any), node });
          return {
            ...probe,
            instanceId: String((inst as any).id ?? (inst as any)._id),
            hostname: inst.hostname,
            instanceStatus: inst.status,
          };
        } catch (err) {
          return {
            instanceId: String((inst as any).id ?? (inst as any)._id),
            hostname: inst.hostname,
            instanceStatus: inst.status,
            status: 'down' as const,
            running: false,
            dockerAvailable: false,
            services: [],
            runningServices: 0,
            totalServices: 0,
            checkedAt: Date.now(),
            message: (err as Error).message || 'health probe failed',
          };
        }
      }),
    );

    const healthy = results.filter((r) => r.status === 'healthy').length;
    const degraded = results.filter((r) => r.status === 'degraded').length;
    const down = results.filter((r) => r.status === 'down').length;
    const runningServices = results.reduce((a, r) => a + (r.runningServices ?? 0), 0);
    const totalServices = results.reduce((a, r) => a + (r.totalServices ?? 0), 0);

    return {
      summary: {
        instances: results.length,
        healthy,
        degraded,
        down,
        runningServices,
        totalServices,
      },
      instances: results,
    };
  }

  private async probeInstanceHealth(instance: {
    id?: string;
    _id?: string;
    status: string;
    nodeId:
      | string
      | {
          id?: string;
          _id?: string;
          provider?: string;
          agentUrl?: string;
          agentHmacSecret?: string;
        }
      | null;
    providerRef?: string | null;
    node?: { id?: string; provider?: string; agentUrl?: string; agentHmacSecret?: string } | null;
  }) {
    const instanceId = String(instance.id ?? instance._id ?? '');
    if (instance.status !== InstanceStatus.RUNNING && instance.status !== InstanceStatus.BOOTING) {
      return {
        instanceId,
        status: 'down' as const,
        running: false,
        dockerAvailable: false,
        services: [],
        runningServices: 0,
        totalServices: 0,
        checkedAt: Date.now(),
        message: `instance ${String(instance.status).toLowerCase()}`,
      };
    }

    const nodeIdRaw = instance.nodeId;
    const nodeId =
      typeof nodeIdRaw === 'string'
        ? nodeIdRaw
        : String((nodeIdRaw as any)?.id ?? (nodeIdRaw as any)?._id ?? '');
    const nodeDoc = await this.fullNodeFor({
      node: instance.node,
      nodeId,
    });
    if (!nodeDoc) {
      throw new AppError('NODE_MISSING', 'Node is unavailable', 503);
    }

    let hmacSecret: string | undefined;
    if ((nodeDoc as any).agentHmacSecret) {
      hmacSecret = aes256GcmDecrypt(
        (nodeDoc as any).agentHmacSecret,
        this.config.get<string>('ONBOARD_ENC_KEY', ''),
      );
    }
    const adapter = this.adapters.forNode({
      id: String((nodeDoc as any).id ?? (nodeDoc as any)._id ?? nodeId),
      provider: (nodeDoc as any).provider,
      agentUrl: (nodeDoc as any).agentUrl ?? undefined,
      hmacSecret,
    });
    const ref = {
      instanceId,
      nodeId: String((nodeDoc as any).id ?? (nodeDoc as any)._id ?? nodeId),
      provider: (nodeDoc as any).provider,
      externalId: instance.providerRef ?? instanceId,
    };
    return withTimeout(adapter.getInstanceHealth(ref), AGENT_HEALTH_TIMEOUT_MS);
  }

  async consoleToken(userId: string, id: string, role?: string) {
    const instance = await this.get(userId, id, role);
    if (instance.status !== InstanceStatus.RUNNING) {
      throw new AppError(
        'NOT_RUNNING',
        'Console is only available when the instance is running',
        409,
      );
    }
    const token = randomToken(24);
    await this.redis.set(
      REDIS_KEYS.consoleToken(token),
      JSON.stringify({ instanceId: id, userId }),
      'EX',
      CONSOLE_TOKEN_TTL_SECONDS,
    );
    return { token, expiresIn: CONSOLE_TOKEN_TTL_SECONDS, namespace: '/ws' };
  }

  /**
   * Resolve the persisted node document for agent calls.
   *
   * `get()` returns a slim node for the customer UI (no agentUrl / secrets),
   * so using `instance.node` directly made adapter lookups fail with
   * "No agent endpoint configured" after an API restart. Route and port
   * updates must use the full node record, including its agent credentials.
   */
  private async fullNodeFor(instance: {
    node?: unknown;
    nodeId?: string | null;
  }): Promise<any | null> {
    const cached = instance.node as any;
    const id = cached?.id ?? cached?._id ?? instance.nodeId;
    if (!id) return null;
    if (cached?.agentUrl && cached?.agentHmacSecret) return cached;
    const node = await NodeModel.findOne({ _id: id }).lean();
    if (!node) return cached ?? null;
    return { ...(node as any), id: String((node as any)._id ?? id) };
  }

  /**
   * The default web route now uses the bare instance hostname, so a route on
   * another instance (`api-foo`) can collide with an instance named
   * `api-foo`. Refuse the change rather than letting Caddy silently pick one.
   */
  /**
   * Resolve marketplace app secrets + dependencies into encrypted envEnc and
   * managedServices. OS images skip dependency validation but still encrypt
   * any free-form env the caller sends.
   */
  private resolveInstanceEnv(
    app: {
      dependencies: AppDependency[];
      envVars: Array<{ key: string; required: boolean }>;
    },
    dto: { env?: Record<string, string>; managedServices?: string[] },
  ): { envEnc: Record<string, string>; managedServices: string[]; monthlyExtraUsd: number } {
    const provided = { ...(dto.env ?? {}) };
    const requestedManaged = new Set(dto.managedServices ?? []);
    const managedServices: string[] = [];
    const envEnc: Record<string, string> = {};
    let monthlyExtraUsd = 0;
    const encKey = this.config.get<string>('ONBOARD_ENC_KEY') || '';

    const encrypt = (key: string, value: string) => {
      if (!encKey) {
        throw new AppError(
          'CONFIG_ERROR',
          'ONBOARD_ENC_KEY is not configured, so app secrets cannot be stored',
          500,
        );
      }
      envEnc[key] = aes256GcmEncrypt(value, encKey);
    };

    for (const dep of app.dependencies) {
      if (requestedManaged.has(dep.key)) {
        if (!dep.managed) {
          throw new AppError(
            'DEPENDENCY_NOT_MANAGED',
            `${dep.label} cannot be provided by NairaCloud — supply your own ${dep.envKey}.`,
            400,
          );
        }
        managedServices.push(dep.key);
        monthlyExtraUsd += dep.managedPriceUsd ?? 0;
        delete provided[dep.envKey];
        continue;
      }

      const value = (provided[dep.envKey] ?? '').trim();
      if (value) {
        encrypt(dep.envKey, value);
        delete provided[dep.envKey];
        continue;
      }

      if (dep.required) {
        throw new AppError(
          'DEPENDENCY_REQUIRED',
          `${dep.label} is required. Provide ${dep.envKey}, or let NairaCloud host it.`,
          400,
          { dependency: dep.key, envKey: dep.envKey, managed: dep.managed },
        );
      }
    }

    const managedEnvKeys = new Set(
      app.dependencies.filter((d) => managedServices.includes(d.key)).map((d) => d.envKey),
    );
    for (const ev of app.envVars) {
      if (managedEnvKeys.has(ev.key) || envEnc[ev.key]) continue;
      const value = (provided[ev.key] ?? '').trim();
      if (value) {
        encrypt(ev.key, value);
        delete provided[ev.key];
        continue;
      }
      if (ev.required) {
        throw new AppError('ENV_REQUIRED', `${ev.key} is required to get this app ready.`, 400, {
          envKey: ev.key,
        });
      }
    }

    // Extra / custom keys the customer pasted while getting the app ready.
    for (const [key, raw] of Object.entries(provided)) {
      const value = (raw ?? '').trim();
      if (!key.trim() || !value) continue;
      encrypt(key.trim(), value);
    }

    return { envEnc, managedServices, monthlyExtraUsd };
  }

  private async assertPlatformHostsAvailable(
    instanceId: string | null,
    hostname: string,
    routes: SiteRoute[],
  ): Promise<void> {
    const desired = platformHostsForRoute(routes, hostname);
    if (desired.size === 0) return;
    const filter: Record<string, unknown> = { deletedAt: null };
    if (instanceId) filter._id = { $ne: instanceId };
    const others = await InstanceModel.find(filter)
      .select({ hostname: 1, routes: 1, webOriginPort: 1, customDomains: 1 })
      .lean();
    for (const other of others) {
      const otherHosts = platformHostsForRoute(
        instanceRoutesOf(other as any),
        String((other as any).hostname ?? ''),
      );
      for (const host of desired) {
        if (otherHosts.has(host)) {
          throw new AppError(
            'HOST_IN_USE',
            `${host} is already used by another site. Choose a different instance hostname or route label.`,
            409,
          );
        }
      }
    }
  }

  private async requireRunningCapable(
    userId: string,
    id: string,
    role: string | undefined,
    allowed: InstanceStatus[],
    platformScope?: PlatformInstanceScope,
  ) {
    const instance = await this.get(
      userId,
      id,
      role,
      platformScope ? { platformScope } : undefined,
    );
    const status = String(instance.status ?? '').toUpperCase();
    if (status === InstanceStatus.SUSPENDED) {
      throw new AppError('SUSPENDED', 'Instance is suspended', 409);
    }
    if (!allowed.includes(status as InstanceStatus)) {
      throw new AppError(
        'INVALID_STATE',
        `Cannot perform this action while instance is ${instance.status}`,
        409,
      );
    }
    if (!instance.nodeId || !instance.providerRef) {
      throw new AppError('NOT_PROVISIONED', 'Instance is not provisioned yet', 409);
    }
    return instance;
  }

  async publishPort(
    userId: string,
    id: string,
    dto: { containerPort: number; protocol?: string },
    role?: string,
  ) {
    const instance = await this.requireRunningCapable(userId, id, role, [InstanceStatus.RUNNING]);
    this.governor.assertPublishableContainerPort(dto.containerPort);
    const current = Array.isArray((instance as any).portMappings)
      ? ((instance as any).portMappings as Array<{ hostPort: number; containerPort: number }>)
      : [];
    const already = current.find((m) => m.containerPort === dto.containerPort);
    if (already) {
      return {
        hostPort: already.hostPort,
        containerPort: already.containerPort,
        portMappings: current,
      };
    }
    this.governor.assertInstanceCanPublishMore(Math.max(current.length, 1));

    const node = await this.fullNodeFor(instance);
    if (!node) throw new AppError('NODE_MISSING', 'Node is unavailable', 503);
    let hmacSecret: string | undefined;
    if (node.agentHmacSecret) {
      hmacSecret = aes256GcmDecrypt(
        node.agentHmacSecret,
        this.config.get<string>('ONBOARD_ENC_KEY', ''),
      );
    }
    const adapter = this.adapters.forNode({
      id: node.id,
      provider: node.provider,
      agentUrl: node.agentUrl ?? undefined,
      hmacSecret,
    });
    const ref = {
      instanceId: instance.id,
      nodeId: instance.nodeId!,
      provider: (node as any).provider,
      externalId: (instance as any).providerRef ?? instance.id,
    };
    let mapping: { hostPort: number; containerPort: number };
    try {
      mapping = await adapter.publishPort(ref, {
        containerPort: dto.containerPort,
        protocol: dto.protocol ?? 'tcp',
      });
    } catch (err: any) {
      const msg = String(err?.response?.data ?? err?.message ?? err);
      if (/limit exceeded/i.test(msg)) {
        throw new AppError('PORT_LIMIT_EXCEEDED', msg, 400);
      }
      if (/not allowed|refusing|out of range|only tcp/i.test(msg)) {
        throw new AppError('PORT_DENIED', msg, 400);
      }
      if (/no container IP|not running/i.test(msg)) {
        throw new AppError('INSTANCE_NOT_RUNNING', msg, 409);
      }
      throw new AppError('PORT_PUBLISH_FAILED', msg.slice(0, 300), 502);
    }

    const sshEntry =
      current.find((m) => m.containerPort === 22) ??
      ((instance as any).sshPort
        ? { hostPort: Number((instance as any).sshPort), containerPort: 22 }
        : null);
    const nextMappings = [
      ...(sshEntry ? [sshEntry] : []),
      ...current.filter((m) => m.containerPort !== 22 && m.containerPort !== mapping.containerPort),
      { hostPort: mapping.hostPort, containerPort: mapping.containerPort },
    ];
    await InstanceModel.updateOne({ _id: instance.id }, { $set: { portMappings: nextMappings } });
    return {
      hostPort: mapping.hostPort,
      containerPort: mapping.containerPort,
      publicUrl: node.ip ? `http://${node.ip}:${mapping.hostPort}` : undefined,
      portMappings: nextMappings,
    };
  }

  async unpublishPort(userId: string, id: string, hostPort: number, role?: string) {
    if (!Number.isInteger(hostPort) || hostPort <= 0) {
      throw new AppError('PORT_INVALID', 'hostPort must be a positive integer', 400);
    }
    const instance = await this.requireRunningCapable(userId, id, role, [
      InstanceStatus.RUNNING,
      InstanceStatus.STOPPED,
    ]);
    const current = Array.isArray((instance as any).portMappings)
      ? ((instance as any).portMappings as Array<{ hostPort: number; containerPort: number }>)
      : [];
    const victim = current.find((m) => m.hostPort === hostPort);
    if (victim?.containerPort === 22 || Number((instance as any).sshPort) === hostPort) {
      throw new AppError('PORT_DENIED', 'Refusing to unpublish the SSH mapping', 400);
    }
    if (!victim) {
      throw new AppError('PORT_NOT_FOUND', `No published port on host port ${hostPort}`, 404);
    }

    const node = await this.fullNodeFor(instance);
    if (!node) throw new AppError('NODE_MISSING', 'Node is unavailable', 503);
    let hmacSecret: string | undefined;
    if (node.agentHmacSecret) {
      hmacSecret = aes256GcmDecrypt(
        node.agentHmacSecret,
        this.config.get<string>('ONBOARD_ENC_KEY', ''),
      );
    }
    const adapter = this.adapters.forNode({
      id: node.id,
      provider: node.provider,
      agentUrl: node.agentUrl ?? undefined,
      hmacSecret,
    });
    const ref = {
      instanceId: instance.id,
      nodeId: instance.nodeId!,
      provider: (node as any).provider,
      externalId: (instance as any).providerRef ?? instance.id,
    };
    try {
      await adapter.unpublishPort(ref, hostPort);
    } catch (err: any) {
      const msg = String(err?.response?.data ?? err?.message ?? err);
      if (/not found/i.test(msg)) {
        // Agent already dropped it — still clear control-plane state.
      } else if (/refusing|SSH/i.test(msg)) {
        throw new AppError('PORT_DENIED', msg, 400);
      } else {
        throw new AppError('PORT_UNPUBLISH_FAILED', msg.slice(0, 300), 502);
      }
    }

    const nextMappings = current.filter((m) => m.hostPort !== hostPort);
    await InstanceModel.updateOne({ _id: instance.id }, { $set: { portMappings: nextMappings } });
    return { ok: true, portMappings: nextMappings };
  }

  async cleanupDeletedInstances() {
    const cutoff = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000);
    const stale = await InstanceModel.find({
      status: InstanceStatus.DELETED,
      deletedAt: { $lt: cutoff },
    }).lean();

    let deleted = 0;
    let failed = 0;

    for (const inst of stale as any[]) {
      try {
        // Clean up DNS records for this instance's hostnames/routes
        const node = (await NodeModel.findById(inst.nodeId).lean()) as
          | { _id: string; ip?: string; ipv6?: string }
          | null;
        if (node && inst.hostname) {
          try {
            const routes = instanceRoutesOf(inst as any);
            await this.platformDns.syncInstance(
              { id: inst._id, hostname: inst.hostname },
              [],
              node.ip,
              node.ipv6,
              normalizeRoutes(routes ?? [], {
                webOriginPort: inst.webOriginPort,
                customDomains: inst.customDomains ?? [],
              }),
            );
          } catch (err) {
            this.logger.warn(
              `DNS cleanup failed for deleted instance ${inst._id}: ${err instanceof Error ? err.message : err}`,
            );
          }
        }

        // Delete related data (backups, usage metrics, etc. cascade via app logic if needed)
        await InstanceModel.deleteOne({ _id: inst._id });
        deleted++;
      } catch (err) {
        this.logger.error(
          `Failed to delete stale instance ${inst._id}: ${err instanceof Error ? err.message : err}`,
        );
        failed++;
      }
    }

    return { deleted, failed, skipped: 0 };
  }

  async attachDomain(
    userId: string,
    id: string,
    domain: string,
    role?: string,
    routeLabel = 'web',
  ) {
    const instance = await this.requireRunningCapable(userId, id, role, [InstanceStatus.RUNNING]);
    const host = domain.trim().toLowerCase().replace(/\.$/, '');
    if (reservedSiteName(host)) {
      throw new AppError(
        'DOMAIN_RESERVED',
        `${host} is a NairaCloud-managed hostname. Attach a domain you control instead.`,
        400,
      );
    }
    const node = await this.fullNodeFor(instance);
    if (!node?.ip) throw new AppError('NODE_MISSING', 'Node is unavailable', 503);
    const nodeIp = String(node.ip);
    const nodeIpv6 = node.ipv6 ? String(node.ipv6) : undefined;
    await this.assertHostAvailable(instance.id, host);
    await this.assertDnsPointsAt(host, nodeIp, nodeIpv6);

    const routes = instanceRoutesOf(instance as any);
    const label = String(routeLabel || 'web').toLowerCase();
    const idx = routes.findIndex((r) => r.label === label);
    if (idx < 0) {
      throw new AppError('ROUTE_NOT_FOUND', `No site labeled "${label}" on this instance`, 404);
    }
    const custom = [...(routes[idx].customDomains ?? [])];
    if (!custom.includes(host)) custom.push(host);
    routes[idx] = { ...routes[idx], customDomains: custom };
    await this.persistAndPushRoutes(instance as any, node, routes);
    const published = publicizeRoutes(routes, instance.hostname, nodeIp, nodeIpv6);
    return {
      ok: true,
      domain: host,
      routeLabel: label,
      routes: published,
      websiteUrl: published.find((r) => r.label === 'web')?.url ?? published[0]?.url,
    };
  }

  async setWebOrigin(userId: string, id: string, originPort: number, role?: string) {
    return this.updateRoute(userId, id, 'web', originPort, role);
  }

  async createRoute(userId: string, id: string, label: string, originPort: number, role?: string) {
    const instance = await this.requireRunningCapable(userId, id, role, [InstanceStatus.RUNNING]);
    const errLabel = validateRouteLabel(label);
    if (errLabel) throw new AppError('ROUTE_LABEL', errLabel, 400);
    const errPort = validateOriginPort(originPort);
    if (errPort) throw new AppError('PORT_DENIED', errPort, 400);
    if (!platformRouteUrl(label, instance.hostname)) {
      throw new AppError(
        'ROUTE_LABEL',
        `label+hostname exceeds DNS label length (63): ${label}-${instance.hostname}`,
        400,
      );
    }
    const routes = instanceRoutesOf(instance as any);
    if (routes.length >= MAX_ROUTES_PER_INSTANCE) {
      throw new AppError(
        'ROUTE_LIMIT',
        `At most ${MAX_ROUTES_PER_INSTANCE} sites per instance`,
        400,
      );
    }
    if (routes.some((r) => r.label === label.toLowerCase())) {
      throw new AppError('ROUTE_EXISTS', `Site "${label}" already exists on this instance`, 409);
    }
    const node = await this.fullNodeFor(instance);
    if (!node) throw new AppError('NODE_MISSING', 'Node is unavailable', 503);
    routes.push({ label: label.toLowerCase(), originPort, customDomains: [] });
    await this.persistAndPushRoutes(instance as any, node, routes);
    const published = publicizeRoutes(routes, instance.hostname, node.ip, node.ipv6);
    return { ok: true, routes: published };
  }

  async updateRoute(userId: string, id: string, label: string, originPort: number, role?: string) {
    const instance = await this.requireRunningCapable(userId, id, role, [InstanceStatus.RUNNING]);
    const errPort = validateOriginPort(originPort);
    if (errPort) throw new AppError('PORT_DENIED', errPort, 400);
    const routes = instanceRoutesOf(instance as any);
    const idx = routes.findIndex((r) => r.label === label.toLowerCase());
    if (idx < 0) {
      throw new AppError('ROUTE_NOT_FOUND', `No site labeled "${label}" on this instance`, 404);
    }
    routes[idx] = { ...routes[idx], originPort };
    const node = await this.fullNodeFor(instance);
    if (!node) throw new AppError('NODE_MISSING', 'Node is unavailable', 503);
    await this.persistAndPushRoutes(instance as any, node, routes);
    const published = publicizeRoutes(routes, instance.hostname, node.ip, node.ipv6);
    return {
      ok: true,
      routes: published,
      webOriginPort: published.find((r) => r.label === 'web')?.originPort ?? originPort,
      websiteUrl: published.find((r) => r.label === 'web')?.url ?? published[0]?.url,
    };
  }

  async deleteRoute(userId: string, id: string, label: string, role?: string) {
    const instance = await this.requireRunningCapable(userId, id, role, [
      InstanceStatus.RUNNING,
      InstanceStatus.STOPPED,
    ]);
    const routes = instanceRoutesOf(instance as any);
    if (routes.length <= 1) {
      throw new AppError('ROUTE_REQUIRED', 'An instance must keep at least one site', 400);
    }
    const next = routes.filter((r) => r.label !== label.toLowerCase());
    if (next.length === routes.length) {
      throw new AppError('ROUTE_NOT_FOUND', `No site labeled "${label}" on this instance`, 404);
    }
    const node = await this.fullNodeFor(instance);
    if (!node) throw new AppError('NODE_MISSING', 'Node is unavailable', 503);
    await this.persistAndPushRoutes(instance as any, node, next);
    return { ok: true, routes: publicizeRoutes(next, instance.hostname, node.ip, node.ipv6) };
  }

  async detachDomain(userId: string, id: string, domain: string, role?: string) {
    const instance = await this.requireRunningCapable(userId, id, role, [
      InstanceStatus.RUNNING,
      InstanceStatus.STOPPED,
    ]);
    const host = decodeURIComponent(domain).trim().toLowerCase().replace(/\.$/, '');
    const routes = instanceRoutesOf(instance as any).map((r) => ({
      ...r,
      customDomains: (r.customDomains ?? []).filter((d) => d !== host),
    }));
    const node = await this.fullNodeFor(instance);
    if (!node) throw new AppError('NODE_MISSING', 'Node is unavailable', 503);
    await this.persistAndPushRoutes(instance as any, node, routes);
    const flat = routes.flatMap((r) => r.customDomains ?? []);
    return {
      ok: true,
      customDomains: flat,
      routes: publicizeRoutes(routes, instance.hostname, node.ip, node.ipv6),
    };
  }

  private async assertHostAvailable(instanceId: string, host: string) {
    const clash = await InstanceModel.findOne({
      _id: { $ne: instanceId },
      deletedAt: null,
      $or: [{ customDomains: host }, { 'routes.customDomains': host }],
    })
      .select('id hostname')
      .lean();
    if (clash) {
      throw new AppError('DOMAIN_IN_USE', `${host} is already attached to another instance`, 409);
    }
  }

  private async assertDnsPointsAt(host: string, nodeIp?: string | null, nodeIpv6?: string | null) {
    let resolved: string[] = [];
    try {
      const recs = await dns.lookup(host, { all: true });
      resolved = recs.map((r) => r.address);
    } catch {
      throw new AppError(
        'DOMAIN_DNS',
        `DNS lookup for ${host} failed. Point an A record at ${nodeIp} first.`,
        400,
      );
    }
    const expected = [nodeIp, nodeIpv6].filter(Boolean) as string[];
    if (!resolved.some((r) => expected.includes(r))) {
      throw new AppError(
        'DOMAIN_DNS',
        `${host} resolves to ${resolved.join(', ') || '(none)'}; it must include ${expected.join(', ')}`,
        400,
      );
    }
  }

  private async persistAndPushRoutes(
    instance: {
      id: string;
      hostname: string;
      nodeId: string | null;
      providerRef?: string | null;
      routes?: unknown;
      webOriginPort?: number;
      customDomains?: string[];
    },
    node: {
      id: string;
      provider: string;
      ip?: string;
      ipv6?: string;
      agentUrl?: string;
      agentHmacSecret?: string;
    },
    routes: SiteRoute[],
  ) {
    await this.assertPlatformHostsAvailable(instance.id, instance.hostname, routes);
    const previousRoutes = normalizeRoutes(instance.routes, {
      webOriginPort: instance.webOriginPort,
      customDomains: instance.customDomains,
    });
    const web = routes.find((r) => r.label === 'web') ?? routes[0];
    const flatDomains = routes.flatMap((r) => r.customDomains ?? []);
    await InstanceModel.updateOne(
      { _id: instance.id },
      {
        $set: {
          routes,
          webOriginPort: web?.originPort ?? 80,
          customDomains: flatDomains,
        },
      },
    );
    // Best-effort: create/update the A records before Caddy asks for a cert.
    await this.platformDns.syncInstance(instance, routes, node.ip, node.ipv6, previousRoutes);
    try {
      await this.pushInstanceRoutes(instance, node, routes);
    } catch (err) {
      // Persist succeeded; agent may be mid-redeploy. Start/restart and HealEdge
      // re-push, so do not roll back the customer's route change.
      this.logger.warn(
        `persistAndPushRoutes ${instance.id}: push failed (${err instanceof Error ? err.message : String(err)})`,
      );
    }
  }

  private async pushInstanceRoutes(
    instance: {
      id: string;
      hostname: string;
      nodeId: string | null;
      providerRef?: string | null;
    },
    node: {
      id: string;
      provider: string;
      ip?: string;
      ipv6?: string;
      agentUrl?: string;
      agentHmacSecret?: string;
    },
    routes: SiteRoute[],
  ) {
    let hmacSecret: string | undefined;
    if (node.agentHmacSecret) {
      hmacSecret = aes256GcmDecrypt(
        node.agentHmacSecret,
        this.config.get<string>('ONBOARD_ENC_KEY', ''),
      );
    }
    const adapter = this.adapters.forNode({
      id: node.id,
      provider: node.provider,
      agentUrl: node.agentUrl ?? undefined,
      hmacSecret,
    });
    const ref = {
      instanceId: instance.id,
      nodeId: instance.nodeId!,
      provider: node.provider,
      externalId: instance.providerRef ?? instance.id,
    };
    const payload = routes.map((r) => ({
      label: r.label,
      originPort: r.originPort,
      hosts: hostsForRoute(r, instance.hostname, node.ip, node.ipv6),
    }));
    if (typeof adapter.setInstanceRoutes === 'function') {
      await adapter.setInstanceRoutes(ref, payload);
      return;
    }
    // Older adapters: collapse to the web route for a single origin.
    const web = routes.find((r) => r.label === 'web') ?? routes[0];
    await adapter.setInstanceDomains(
      ref,
      hostsForRoute(web, instance.hostname, node.ip, node.ipv6),
      web?.originPort ?? 80,
    );
  }

  private async lifecycle(
    instance: {
      id: string;
      nodeId: string | null;
      providerRef: string | null;
      node?: { provider: string } | null;
    },
    op: 'start' | 'stop' | 'restart',
    next: InstanceStatus,
  ) {
    const node = await this.fullNodeFor(instance);
    if (!node) throw new AppError('NODE_MISSING', 'Node is unavailable', 503);
    let hmacSecret: string | undefined;
    if (node.agentHmacSecret) {
      hmacSecret = aes256GcmDecrypt(
        node.agentHmacSecret,
        this.config.get<string>('ONBOARD_ENC_KEY', ''),
      );
    }
    // Resolve the adapter from the NODE's persisted agentUrl/secret so power
    // actions keep working after an api restart (the in-memory registry is
    // only seeded at onboarding/boot and is lost otherwise).
    const adapter = this.adapters.forNode({
      id: node.id,
      provider: node.provider,
      agentUrl: node.agentUrl ?? undefined,
      hmacSecret,
    });
    const ref = {
      instanceId: instance.id,
      nodeId: instance.nodeId!,
      provider: (node as any).provider,
      externalId: instance.providerRef ?? instance.id,
    };
    if (op === 'start') await adapter.startInstance(ref);
    if (op === 'stop') await adapter.stopInstance(ref);
    if (op === 'restart') await adapter.restartInstance(ref);
    await InstanceModel.updateOne({ _id: instance.id }, { $set: { status: next } });
    // Re-push HTTP sites after start/restart so multi-route Caddy Hosts survive
    // agent restarts or a domains.json that only had the legacy single-site shape.
    if (op === 'start' || op === 'restart') {
      try {
        const fresh = await InstanceModel.findOne({ _id: instance.id }).lean();
        if (fresh) {
          const routes = instanceRoutesOf(fresh as any);
          await this.platformDns.syncInstance(
            {
              id: String((fresh as any)._id ?? (fresh as any).id ?? instance.id),
              hostname: (fresh as any).hostname,
            },
            routes,
            node.ip,
            node.ipv6,
          );
          await this.pushInstanceRoutes(
            {
              id: String((fresh as any)._id ?? (fresh as any).id ?? instance.id),
              hostname: (fresh as any).hostname,
              nodeId: (fresh as any).nodeId ?? instance.nodeId,
              providerRef: (fresh as any).providerRef ?? instance.providerRef,
            },
            node,
            routes,
          );
        }
      } catch (err) {
        this.logger.warn(
          `lifecycle ${op} ${instance.id}: push routes failed (${err instanceof Error ? err.message : String(err)})`,
        );
      }
    }
    await this.notifications.instanceStatus(instance.id);
  }

  /**
   * Quarantine an instance: stop its container on the node, suspend it, and
   * surface the reason to the owner's dashboard. `appealDeadline` is null for
   * an indefinite (operator-lifted) quarantine. Returns the updated instance.
   */
  async quarantine(
    instanceId: string,
    opts: {
      reason: string;
      source: 'security' | 'admin' | 'abuse';
      appealDeadline?: Date | null;
      securityEventId?: string;
    },
  ) {
    const instance = await InstanceModel.findOne({ _id: instanceId });
    if (!instance || instance.deletedAt) throw new AppError('NOT_FOUND', 'Instance not found', 404);

    // Stop the container on the node so the quarantine is real isolation, not
    // just a control-plane flag. Best-effort: if the node is unreachable we
    // still mark the instance quarantined so the owner is blocked and informed.
    if (instance.nodeId) {
      const node = (await NodeModel.findOne({ _id: instance.nodeId }).lean()) as any;
      if (!node) {
        this.logger.warn(
          `quarantine ${instanceId}: node ${instance.nodeId} missing — marking without stop`,
        );
      } else {
        try {
          let hmacSecret: string | undefined;
          if (node.agentHmacSecret) {
            hmacSecret = aes256GcmDecrypt(
              node.agentHmacSecret,
              this.config.get<string>('ONBOARD_ENC_KEY', ''),
            );
          }
          const adapter = this.adapters.forNode({
            id: node.id,
            provider: node.provider,
            agentUrl: node.agentUrl ?? undefined,
            hmacSecret,
          });
          const ref = {
            instanceId: instance.id,
            nodeId: instance.nodeId!,
            provider: node.provider,
            externalId: instance.providerRef ?? instance.id,
          };
          await adapter.stopInstance(ref);
        } catch (err) {
          this.logger.warn(
            `quarantine ${instanceId}: stopInstance failed (${err instanceof Error ? err.message : String(err)}) — marking quarantined anyway`,
          );
        }
      }
    }

    await InstanceModel.updateOne(
      { _id: instanceId },
      {
        $set: {
          status: InstanceStatus.SUSPENDED,
          errorMessage: `Quarantine: ${opts.reason}`,
          quarantine: {
            active: true,
            reason: opts.reason,
            quarantinedAt: new Date(),
            appealDeadline: opts.appealDeadline ?? null,
            source: opts.source,
            securityEventId: opts.securityEventId ?? null,
          },
        },
      },
    );

    if (instance.userId) {
      try {
        await this.notifications.securityQuarantined({
          userId: instance.userId,
          instanceHostname: instance.hostname || instance.id,
          reason: opts.reason,
          appealDeadline: opts.appealDeadline ?? null,
        });
      } catch (err) {
        this.logger.error(`quarantine notification failed for ${instance.userId}: ${err}`);
      }
    }
    return {
      message: 'Instance quarantined',
      id: instanceId,
      status: InstanceStatus.SUSPENDED,
      quarantine: {
        active: true,
        reason: opts.reason,
        appealDeadline: opts.appealDeadline ?? null,
        source: opts.source,
      },
    };
  }

  /** Lift a quarantine: clear the block and return the instance to STOPPED. */
  async unquarantine(instanceId: string) {
    const instance = await InstanceModel.findOne({ _id: instanceId });
    if (!instance || instance.deletedAt) throw new AppError('NOT_FOUND', 'Instance not found', 404);
    await InstanceModel.updateOne(
      { _id: instanceId },
      { $set: { status: InstanceStatus.STOPPED, quarantine: { active: false } } },
    );
    return { message: 'Instance unquarantined (stopped). Customer can start it.', id: instanceId };
  }

  /**
   * Manual payment verification. When the Paystack webhook is delayed or lost,
   * the user can click "Payment verified" on the dashboard to trigger
   * re-verification. If the payment is confirmed, provisioning starts.
   */
  async verifyPayment(userId: string, id: string, role?: string) {
    const instance = await this.get(userId, id, role);
    const payment = await PaymentModel.findOne({ instanceId: id });
    if (!payment) {
      throw new AppError('NOT_FOUND', 'No payment found for this instance', 404);
    }
    if (payment.status === 'SUCCESS') {
      // Payment already verified — trigger provisioning if still CREATING
      if (instance.status === InstanceStatus.CREATING) {
        await this.provisioning.add(
          JOBS.PROVISION_INSTANCE,
          { instanceId: instance.id },
          { attempts: 3, backoff: { type: 'exponential', delay: 2000 } },
        );
      }
      return { status: 'SUCCESS', message: 'Payment verified — provisioning started' };
    }
    // Re-verify with Paystack
    const verified = await this.paystack.verify(payment.reference);
    if (verified.status === 'success') {
      // Mark payment as SUCCESS
      await PaymentModel.updateOne(
        { _id: payment.id },
        { $set: { status: 'SUCCESS', rawPayload: verified as any } },
      );
      // Create subscription
      await SubscriptionModel.create({
        userId: instance.userId,
        instanceId: instance.id,
        planId: instance.planId,
        status: 'ACTIVE',
        nextBillingDate: addMonth(new Date()),
      });
      // Trigger provisioning
      await this.provisioning.add(
        JOBS.PROVISION_INSTANCE,
        { instanceId: instance.id },
        { attempts: 3, backoff: { type: 'exponential', delay: 2000 } },
      );
      return { status: 'SUCCESS', message: 'Payment verified — provisioning started' };
    }
    return { status: verified.status, message: 'Payment not yet confirmed' };
  }

  /**
   * Poll payment status while instance is CREATING. Frontend calls this
   * every 5s until the instance is provisioned or payment fails.
   */
  async paymentStatus(userId: string, id: string, role?: string) {
    const instance = await this.get(userId, id, role);
    const payment = await PaymentModel.findOne({ instanceId: id });
    return {
      instanceStatus: instance.status,
      paymentStatus: payment?.status ?? 'NOT_FOUND',
      verified: payment?.status === 'SUCCESS',
      provisioned: instance.status !== InstanceStatus.CREATING,
    };
  }

  /** ---------------------------- cluster password recovery ---------------------------- */

  /** Generate a 6-digit OTP, store in Redis (with attempt counter), email it to the user,
   *  and ask a cluster-knowledge question whose answer is validated against the plan.
   *  Returns the question text the UI should display.
   */
  async startRecovery(
    userId: string,
    instanceId: string,
    email?: string,
    answer?: string,
  ): Promise<{ otpSent: boolean; question: string; instance: any }> {
    const [instance, user] = await Promise.all([
      this.get(userId, instanceId),
      UserModel.findById(userId),
    ]);
    if (instance.userId !== userId && user?.role !== 'ADMIN' && user?.role !== 'SUPPORT') {
      throw new AppError('NOT_FOUND', 'Instance not found', 404);
    }
    // ensure we have the user's email
    const owner = await UserModel.findOne({ _id: instance.userId }).select('email');
    const recipientEmail = email ?? owner?.email ?? '';
    if (!recipientEmail) throw new AppError('NO_EMAIL', 'No email on file for this instance', 400);

    // generate a 6-digit OTP
    const digits = '0123456789';
    let otp = '';
    for (let i = 0; i < 6; i++) otp += digits[Math.floor(Math.random() * 10)];

    // store in Redis with TTL and attempt counter
    const redis = await this.redis;
    const otpKey = REDIS_KEYS.emailOtp(recipientEmail);
    const attemptsKey = REDIS_KEYS.emailOtpAttempts(recipientEmail);
    await redis.set(otpKey, otp, 'EX', OTP_TTL_SECONDS);
    await redis.set(attemptsKey, '0', 'EX', OTP_TTL_SECONDS);

    // email the OTP
    await this.mail.send({
      to: recipientEmail,
      subject: '[NairaCloud] Cluster password recovery — your OTP',
      text: `Your OTP for resetting the root password on instance ${instance.hostname} is: ${otp}\n\nThis code will expire in 10 minutes. If you did not request this, please ignore this email.`,
      html: `<p>Your OTP for resetting the root password on instance <b>${instance.hostname}</b> is: <b>${otp}</b></p><p>This code will expire in 10 minutes. If you did not request this, please ignore this email.</p>`,
    });

    // build a cluster-knowledge question from the plan's profile
    const plan = await PlanModel.findOne({ _id: instance.planId });
    const cpuCores = plan?.cpu ?? 1;
    const ramGb = (plan?.ramMb ?? 1024) / 1024;
    const diskGb = plan?.storageGb ?? 20;
    // ask something simple the user should know from their plan selection
    const question = `Your plan gives you ${cpuCores} vCPU, ${ramGb} GB RAM and ${diskGb} GB disk. What is the total amount of RAM (in GB) you pay for? (e.g. 1, 2, 4)`;
    return { otpSent: true, question, instance };
  }

  /** Verify the OTP + answer. On success, generate a strong root password,
   *  set it inside the running container via the Go agent, encrypt + persist it,
   *  and email the plain-text password to the user.
   */
  async verifyRecovery(
    userId: string,
    instanceId: string,
    otp: string,
    answer: string,
  ): Promise<{ ok: boolean; password?: string; emailSent: boolean }> {
    const [instance, user] = await Promise.all([
      this.get(userId, instanceId),
      UserModel.findById(userId),
    ]);
    if (instance.userId !== userId && user?.role !== 'ADMIN' && user?.role !== 'SUPPORT') {
      throw new AppError('NOT_FOUND', 'Instance not found', 404);
    }

    const redis = await this.redis;
    // Look up OTP by the instance owner's email (the address the OTP was sent to).
    // instance.ownerEmail is not a schema field — always resolve via UserModel.
    const owner = await UserModel.findOne({ _id: instance.userId }).select('email');
    const ownerEmail = owner?.email ?? '';
    const otpKey = REDIS_KEYS.emailOtp(ownerEmail);
    const attemptsKey = REDIS_KEYS.emailOtpAttempts(ownerEmail);
    const storedOtp = await redis.get(otpKey);
    const attempts = parseInt((await redis.get(attemptsKey)) || '0', 10);

    if (storedOtp !== otp) {
      // increment attempts and short-circuit
      await redis.incr(attemptsKey);
      if (attempts >= OTP_MAX_ATTEMPTS - 1) {
        // expire after max attempts
        await redis.del(otpKey, attemptsKey);
      }
      throw new AppError('INVALID_OTP', 'Invalid or expired OTP', 400);
    }

    // --- validate the cluster-knowledge answer ---
    // The answer should match the plan's RAM in GB (the question asks for total RAM).
    const plan = await PlanModel.findOne({ _id: instance.planId });
    const ramGb = (plan?.ramMb ?? 1024) / 1024;
    const answerNum = parseFloat(answer);
    if (Number.isNaN(ramGb) || Math.abs(ramGb - answerNum) > 0.5) {
      // wrong answer, penalize attempts but keep OTP valid for another try
      await redis.incr(REDIS_KEYS.emailOtpAttempts(ownerEmail));
      throw new AppError(
        'INVALID_ANSWER',
        'Your answer does not match the plan resources. Try again.',
        400,
      );
    }

    // OTP valid + answer correct → generate password + set it
    const strongPass = randomPassword(16); // 16-char strong password
    // set inside the running container (Go agent)
    try {
      await this.adapters
        .forNode({
          id: instance.nodeId ?? '',
          provider: instance.provider ?? 'manual',
          agentUrl: instance.agentUrl ?? undefined,
          hmacSecret: instance.agentHmacSecret ?? undefined,
        })
        .setInstancePassword(
          {
            instanceId: instance.id,
            nodeId: instance.nodeId ?? '',
            provider: instance.provider ?? 'manual',
            externalId: instance.id,
          },
          strongPass,
        );
    } catch (e) {
      this.logger.error(`SetRootPassword agent failed: ${e instanceof Error ? e.message : e}`);
      // if agent fails, still try to persist encrypted password locally for later
    }

    // encrypt + persist in Mongo
    const encKey = this.config.get<string>('ONBOARD_ENC_KEY') || '';
    let rootPasswordEnc: string | undefined;
    if (encKey) {
      try {
        rootPasswordEnc = aes256GcmEncrypt(strongPass, encKey);
      } catch {
        this.logger.warn(`Could not encrypt new root password for instance ${instance.id}`);
      }
    }

    // save encrypted password to instance model
    await InstanceModel.findOneAndUpdate(
      { _id: instance.id },
      { $set: { authMethod: instance.authMethod, rootPasswordEnc } },
      { new: true },
    );

    // email the plain-text password to the user
    const recipient = ownerEmail ?? '';
    if (recipient) {
      await this.mail.send({
        to: recipient,
        subject: `[NairaCloud] Your new root password for ${instance.hostname}`,
        text: `Your new root password for instance ${instance.hostname} is: ${strongPass}\n\nKeep this password safe. You can also SSH using any SSH key registered to your account.\n\nIf you did not request this, please ignore this email or contact support immediately.`,
        html: `<p>Your new root password for instance <b>${instance.hostname}</b> is: <b>${strongPass}</b></p><p>Keep this password safe. You can also SSH using any SSH key registered to your account.</p><p>If you did not request this, please ignore this email or contact support immediately.</p>`,
      });
    }

    // clear the OTP from Redis
    await redis.del(otpKey, REDIS_KEYS.emailOtpAttempts(ownerEmail));

    return { ok: true, password: strongPass, emailSent: !!recipient };
  }

  /** ---------------------------- mass password reset (all instances) ---------------------------- */

  /** Initiate a mass password reset for every non-deleted instance.
   *  Sends an email OTP to each instance owner. Owners then verify via
   *  the per-instance recovery/verify endpoint (OTP + plan-knowledge answer)
   *  to set a new root password. Admin-only.
   */
  async initiateMassPasswordReset(adminId: string): Promise<{
    total: number;
    sent: number;
    failed: Array<{ instanceId: string; hostname: string; error: string }>;
  }> {
    const admin = await UserModel.findById(adminId);
    if (!admin || admin.role !== Role.ADMIN) {
      throw new AppError('FORBIDDEN', 'Mass password reset is admin-only', 403);
    }

    const instances = await InstanceModel.find({
      deletedAt: null,
      status: { $ne: InstanceStatus.DELETED },
    }).lean();

    const redis = await this.redis;
    const failed: Array<{ instanceId: string; hostname: string; error: string }> = [];

    for (const instance of instances) {
      try {
        const owner = await UserModel.findOne({ _id: instance.userId }).select('email');
        const recipientEmail = owner?.email ?? '';
        if (!recipientEmail) {
          failed.push({
            instanceId: instance.id,
            hostname: instance.hostname,
            error: 'no email on file for instance owner',
          });
          continue;
        }

        // 6-digit OTP
        const digits = '0123456789';
        let otp = '';
        for (let i = 0; i < 6; i++) otp += digits[Math.floor(Math.random() * 10)];

        const otpKey = REDIS_KEYS.emailOtp(recipientEmail);
        const attemptsKey = REDIS_KEYS.emailOtpAttempts(recipientEmail);
        await redis.set(otpKey, otp, 'EX', OTP_TTL_SECONDS);
        await redis.set(attemptsKey, '0', 'EX', OTP_TTL_SECONDS);

        await this.mail.send({
          to: recipientEmail,
          subject: '[NairaCloud] Mass password reset — your OTP',
          text: `A mass password reset has been initiated for all instances. Your OTP for instance ${instance.hostname} is: ${otp}\n\nVerify via the instance recovery page (OTP + your plan's RAM in GB). This code expires in 10 minutes. If you did not request this, contact support immediately.`,
          html: `<p>A mass password reset has been initiated for all instances.</p><p>Your OTP for instance <b>${instance.hostname}</b> is: <b>${otp}</b></p><p>Verify via the instance recovery page (OTP + your plan's RAM in GB). This code expires in 10 minutes.</p><p>If you did not request this, contact support immediately.</p>`,
        });
      } catch (err: any) {
        failed.push({
          instanceId: instance.id,
          hostname: instance.hostname,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    return {
      total: instances.length,
      sent: instances.length - failed.length,
      failed,
    };
  }

  /** Restart every non-deleted instance (cluster restart).
   *  Best-effort: unreachable nodes are logged but the instance is still
   *  counted as attempted. Admin-only.
   */
  async restartAllInstances(adminId: string): Promise<{
    total: number;
    restarted: number;
    failed: Array<{ instanceId: string; hostname: string; error: string }>;
  }> {
    const admin = await UserModel.findById(adminId);
    if (!admin || admin.role !== Role.ADMIN) {
      throw new AppError('FORBIDDEN', 'Cluster restart is admin-only', 403);
    }

    const instances = await InstanceModel.find({
      deletedAt: null,
      status: { $ne: InstanceStatus.DELETED },
    }).lean();

    const failed: Array<{ instanceId: string; hostname: string; error: string }> = [];
    let restarted = 0;

    for (const instance of instances) {
      if (!instance.nodeId) {
        failed.push({
          instanceId: instance.id,
          hostname: instance.hostname,
          error: 'no node assigned',
        });
        continue;
      }
      const node = (await NodeModel.findOne({ _id: instance.nodeId }).lean()) as any;
      if (!node) {
        failed.push({
          instanceId: instance.id,
          hostname: instance.hostname,
          error: 'node not found',
        });
        continue;
      }
      try {
        let hmacSecret: string | undefined;
        if (node.agentHmacSecret) {
          hmacSecret = aes256GcmDecrypt(
            node.agentHmacSecret,
            this.config.get<string>('ONBOARD_ENC_KEY', ''),
          );
        }
        const adapter = this.adapters.forNode({
          id: node.id,
          provider: node.provider,
          agentUrl: node.agentUrl ?? undefined,
          hmacSecret,
        });
        const ref = {
          instanceId: instance.id,
          nodeId: instance.nodeId!,
          provider: node.provider,
          externalId: instance.providerRef ?? instance.id,
        };
        await adapter.restartInstance(ref);
        restarted++;
      } catch (err: any) {
        failed.push({
          instanceId: instance.id,
          hostname: instance.hostname,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    return { total: instances.length, restarted, failed };
  }
}

/**
 * Largest-Triangle-Three-Buckets downsampling: keeps peaks and overall shape
 * while reducing to at most `max` points. Runs in O(n) and produces a much
 * better-looking chart than naive decimation.
 */
function downsampleMetricPoints(points: any[], max = 80): any[] {
  if (points.length <= max) return points;
  const sampled: any[] = [];
  const size = points.length;
  sampled.push(points[0]);
  const step = (size - 2) / (max - 2);
  let a = 0;
  for (let i = 0; i < max - 2; i++) {
    const avgStart = Math.floor((i + 1) * step) + 1;
    const avgEnd = Math.floor((i + 2) * step) + 1;
    const avgRange = points.slice(avgStart, avgEnd > size ? size : avgEnd);
    let avgX = 0;
    let avgY = 0;
    for (const p of avgRange) {
      avgX += new Date(p.timestamp).getTime();
      avgY += p.cpuPct + p.ramMb + p.diskGb + p.networkMb;
    }
    avgX /= avgRange.length;
    avgY /= avgRange.length;
    const rangeStart = Math.floor(i * step) + 1;
    const rangeEnd = Math.floor((i + 1) * step) + 1;
    const rangeR = points.slice(rangeStart, rangeEnd > size ? size : rangeEnd);
    let maxArea = -1;
    let maxAreaIndex = rangeStart;
    const x1 = new Date(points[a].timestamp).getTime();
    const y1 = points[a].cpuPct + points[a].ramMb + points[a].diskGb + points[a].networkMb;
    for (const p of rangeR) {
      const x2 = new Date(p.timestamp).getTime();
      const y2 = p.cpuPct + p.ramMb + p.diskGb + p.networkMb;
      const area = Math.abs((x2 - x1) * (avgY - y1) - (avgX - x1) * (y2 - y1)) / 2;
      if (area > maxArea) {
        maxArea = area;
        maxAreaIndex = points.indexOf(p);
      }
    }
    sampled.push(points[maxAreaIndex]);
    a = maxAreaIndex;
  }
  sampled.push(points[size - 1]);
  return sampled;
}
