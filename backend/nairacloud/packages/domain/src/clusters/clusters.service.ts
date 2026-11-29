import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AppError, aes256GcmEncrypt } from '@nairacloud/common';
import {
  AppModel,
  ClusterModel,
  ClusterStatus,
  PlanModel,
  UserModel,
  type AppDependency,
} from '@nairacloud/mongoose';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { QUEUES, JOBS } from '@nairacloud/common';
import { AiChatService } from '../support/ai-chat.service';

/**
 * Recommendation engine — validates that a plan can run an app before any
 * provisioning happens. Mirrors PRD v2 §3.4.
 */
export interface RecommendationResult {
  ok: boolean;
  reason?: string;
  recommendedPlanId?: string;
  warning?: string;
  /** One-line, Groq-written nudge ("size up or it will crawl"). Falls back to
   *  `reason`/`warning` when the model is unavailable. */
  advice?: string;
  expected?: Record<string, unknown>;
}

/**
 * Expected performance lookup table (PRD v2 §3.4 getExpected).
 * Keyed by {appSlug}-{planSlug}.
 */
const EXPECTED_PERFORMANCE: Record<string, Record<string, unknown>> = {
  'chatwoot-starter': {
    agents: 10,
    conversations: '1,000/month',
    latency: '600ms',
    note: 'Good for small teams testing the waters.',
  },
  'chatwoot-pro': {
    agents: 50,
    conversations: '10,000/month',
    latency: '300ms',
    note: 'Recommended for growing support teams.',
  },
  'chatwoot-scale': {
    agents: 200,
    conversations: '50,000/month',
    latency: '150ms',
    note: 'High-volume production support.',
  },
  'n8n-starter': {
    workflows: 5,
    executions: '1,000/month',
    latency: '800ms',
    note: 'Light automation for personal use.',
  },
  'n8n-pro': {
    workflows: 25,
    executions: '10,000/month',
    latency: '400ms',
    note: 'Recommended for team automation.',
  },
  'n8n-scale': {
    workflows: 100,
    executions: '100,000/month',
    latency: '200ms',
    note: 'Enterprise automation workloads.',
  },
  'wordpress-starter': {
    users: 5,
    monthlyVisitors: '10,000',
    latency: '500ms',
    note: 'Small blog or portfolio site.',
  },
  'wordpress-pro': {
    users: 25,
    monthlyVisitors: '100,000',
    latency: '300ms',
    note: 'Recommended for business sites.',
  },
  'wordpress-scale': {
    users: 100,
    monthlyVisitors: '1,000,000',
    latency: '150ms',
    note: 'High-traffic production site.',
  },
};

@Injectable()
export class ClustersService {
  private readonly logger = new Logger(ClustersService.name);
  /** Advice is deterministic per app+plan pair, so cache it to avoid repeat model calls. */
  private readonly adviceCache = new Map<string, string>();

  constructor(
    @InjectQueue(QUEUES.CLUSTERS) private readonly clustersQueue: Queue,
    private readonly ai: AiChatService,
    private readonly config: ConfigService,
  ) {}

  private mapApp(a: any) {
    return { ...a, id: String(a._id) };
  }

  /** Customer marketplace: ACTIVE apps only. */
  async listApps() {
    const apps = await AppModel.find({ status: 'ACTIVE' }).sort({ createdAt: 1 }).lean();
    return (apps as any[]).map((a) => this.mapApp(a));
  }

  /** Get a single ACTIVE app by slug or id. */
  async getApp(id: string) {
    const app = await AppModel.findOne({
      $or: [{ _id: id }, { slug: id }],
      status: 'ACTIVE',
    })
      .lean()
      .then((a) => a as any);
    if (!app) throw new AppError('NOT_FOUND', 'App not found', 404);
    return this.mapApp(app);
  }

  /** Admin: all apps including DRAFT / DISABLED. */
  async adminListApps() {
    const apps = await AppModel.find().sort({ updatedAt: -1 }).lean();
    return (apps as any[]).map((a) => this.mapApp(a));
  }

  async adminGetApp(id: string) {
    const app = await AppModel.findOne({ $or: [{ _id: id }, { slug: id }] })
      .lean()
      .then((a) => a as any);
    if (!app) throw new AppError('NOT_FOUND', 'App not found', 404);
    return this.mapApp(app);
  }

  async adminCreateApp(input: {
    name: string;
    slug?: string;
    category: 'support' | 'dev-tool' | 'ai' | 'website';
    icon?: string;
    description?: string;
    dockerCompose?: string;
    minRam: number;
    recommendedRam: number;
    minDisk: number;
    defaultPort: number;
    envVars?: unknown[];
    dependencies?: unknown[];
    status?: 'DRAFT' | 'ACTIVE' | 'DISABLED';
  }) {
    const name = input.name.trim();
    if (name.length < 2) throw new AppError('VALIDATION_ERROR', 'App name is required', 400);
    const slug = (input.slug?.trim() || name)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 48);
    if (!/^[a-z0-9-]{2,48}$/.test(slug)) {
      throw new AppError('VALIDATION_ERROR', 'Slug must be 2-48 chars of a-z, 0-9, and -', 400);
    }
    const clash = await AppModel.findOne({ slug });
    if (clash) throw new AppError('APP_EXISTS', 'An app with that slug already exists', 409);
    if (input.minRam < 256 || input.recommendedRam < input.minRam) {
      throw new AppError('VALIDATION_ERROR', 'recommendedRam must be >= minRam (>= 256)', 400);
    }
    const created = await AppModel.create({
      name,
      slug,
      category: input.category,
      icon: input.icon?.trim() || null,
      description: input.description?.trim() || null,
      dockerCompose: input.dockerCompose?.trim() || null,
      minRam: input.minRam,
      recommendedRam: input.recommendedRam,
      minDisk: input.minDisk,
      defaultPort: input.defaultPort,
      envVars: input.envVars ?? [],
      dependencies: input.dependencies ?? [],
      status: input.status ?? 'DRAFT',
    });
    return this.mapApp(created.toJSON());
  }

  async adminUpdateApp(
    id: string,
    patch: Partial<{
      name: string;
      category: 'support' | 'dev-tool' | 'ai' | 'website';
      icon: string;
      description: string;
      dockerCompose: string;
      minRam: number;
      recommendedRam: number;
      minDisk: number;
      defaultPort: number;
      envVars: unknown[];
      dependencies: unknown[];
      status: 'DRAFT' | 'ACTIVE' | 'DISABLED';
    }>,
  ) {
    const app = await AppModel.findOne({ $or: [{ _id: id }, { slug: id }] });
    if (!app) throw new AppError('NOT_FOUND', 'App not found', 404);
    if (patch.name !== undefined) {
      const name = patch.name.trim();
      if (name.length < 2) throw new AppError('VALIDATION_ERROR', 'App name is required', 400);
      app.name = name;
    }
    if (patch.category !== undefined) app.category = patch.category;
    if (patch.icon !== undefined) app.icon = patch.icon.trim() || null;
    if (patch.description !== undefined) app.description = patch.description.trim() || null;
    if (patch.dockerCompose !== undefined) app.dockerCompose = patch.dockerCompose.trim() || null;
    if (patch.minRam !== undefined) app.minRam = patch.minRam;
    if (patch.recommendedRam !== undefined) app.recommendedRam = patch.recommendedRam;
    if (patch.minDisk !== undefined) app.minDisk = patch.minDisk;
    if (patch.defaultPort !== undefined) app.defaultPort = patch.defaultPort;
    if (patch.envVars !== undefined) app.envVars = patch.envVars;
    if (patch.dependencies !== undefined) app.dependencies = patch.dependencies;
    if (patch.status !== undefined) app.status = patch.status;
    if (app.recommendedRam < app.minRam) {
      throw new AppError('VALIDATION_ERROR', 'recommendedRam must be >= minRam', 400);
    }
    app.updatedAt = new Date();
    await app.save();
    return this.mapApp(app.toJSON());
  }

  async adminDeleteApp(id: string) {
    const app = await AppModel.findOne({ $or: [{ _id: id }, { slug: id }] });
    if (!app) throw new AppError('NOT_FOUND', 'App not found', 404);
    const appId = String(app._id);
    const inUse = await ClusterModel.countDocuments({
      appId,
      status: { $nin: [ClusterStatus.DELETED, ClusterStatus.FAILED] },
    });
    if (inUse > 0) {
      throw new AppError(
        'APP_IN_USE',
        `App has ${inUse} active cluster(s). Set status DISABLED instead of deleting.`,
        409,
      );
    }
    await AppModel.deleteOne({ _id: appId });
    return { deleted: true, id: appId };
  }

  /** Recommendation engine — check app/plan fit BEFORE provisioning (PRD v2 §3.4). */
  recommend(appId: string, planId: string): Promise<RecommendationResult> {
    return this.check(appId, planId);
  }

  private async check(appId: string, planId: string): Promise<RecommendationResult> {
    const [app, plan] = await Promise.all([
      // Accept either the App id or its slug so callers (e.g. the deploy wizard)
      // can ask for advice with just the catalog slug.
      AppModel.findOne({ $or: [{ _id: appId }, { slug: appId }] })
        .lean()
        .then((a) => a as any),
      PlanModel.findById(planId)
        .lean()
        .then((p) => p as any),
    ]);
    if (!app) throw new AppError('NOT_FOUND', 'App not found', 404);
    if (!plan || plan.status !== 'ACTIVE') {
      throw new AppError('NOT_FOUND', 'Plan not found', 404);
    }

    const key = `${app.slug}-${plan.slug ?? plan.id}`;
    const expected = EXPECTED_PERFORMANCE[key];

    if (plan.ramMb < app.minRam) {
      const recommended = await this.findPlanByRam(app.recommendedRam);
      const reason = `This app needs at least ${app.minRam} MB RAM. The ${plan.name} plan only has ${plan.ramMb} MB.`;
      const advice = await this.aiAdvice(app, plan, recommended);
      return {
        ok: false,
        reason,
        recommendedPlanId: recommended?._id?.toString(),
        ...(advice ? { advice } : {}),
      };
    }

    if (plan.ramMb < app.recommendedRam) {
      const recommended = await this.findPlanByRam(app.recommendedRam);
      const recName = recommended?.name ? ` We suggest the ${recommended.name} plan.` : '';
      const warning = `${app.name} will run on ${plan.name}, but it runs best with at least ${Math.round(
        app.recommendedRam / 1024,
      )} GB RAM. Below that it may feel slow under load.${recName}`;
      const advice = await this.aiAdvice(app, plan, recommended);
      return {
        ok: true,
        warning,
        recommendedPlanId: recommended?._id?.toString(),
        ...(advice ? { advice } : {}),
        expected: expected ?? { note: 'Performance data not available yet.' },
      };
    }

    return { ok: true, expected: expected ?? { note: 'Performance data not available yet.' } };
  }

  /**
   * Ask Groq for a one-line, friendly nudge explaining why a bigger plan keeps
   * the app responsive. Returns null (never throws) when the model is offline,
   * so the caller can fall back to the deterministic warning.
   */
  private async aiAdvice(
    app: { name: string; minRam: number; recommendedRam: number },
    plan: { name: string; ramMb: number },
    recommended?: { name: string; ramMb: number } | null,
  ): Promise<string | null> {
    const cacheKey = `${app.name}|${plan.name}|${recommended?.name ?? '-'}`;
    const cached = this.adviceCache.get(cacheKey);
    if (cached) return cached;

    const system = [
      "You are NairaCloud's deployment advisor. NairaCloud runs open-source apps on flat-rate USD plans.",
      'Given an app and the plan a customer picked, write ONE friendly sentence (max 170 characters)',
      'explaining why sizing up keeps the app fast, and name the suggested plan.',
      'Plain text only: no markdown, no greeting, no price, no bullet points.',
    ].join(' ');

    const userContent = [
      `App: ${app.name} — minimum ${app.minRam} MB RAM, recommended ${app.recommendedRam} MB.`,
      `Customer chose: ${plan.name} (${plan.ramMb} MB RAM).`,
      recommended ? `Better fit: ${recommended.name} (${recommended.ramMb} MB RAM).` : '',
    ]
      .filter(Boolean)
      .join('\n');

    const advice = await this.ai.explain(system, userContent, 120);
    if (advice) this.adviceCache.set(cacheKey, advice);
    return advice;
  }

  private async findPlanByRam(ramMb: number) {
    return PlanModel.findOne({ ramMb: { $gte: ramMb }, status: 'ACTIVE' })
      .sort({ ramMb: 1 })
      .lean()
      .then((p) => p as any);
  }

  /** Create a cluster: validate recommendation, then queue provisioning (PRD v2 §3.3). */
  async createCluster(
    userId: string,
    dto: {
      appId: string;
      planId: string;
      env?: Record<string, string>;
      managedServices?: string[];
    },
    opts: { role?: string } = {},
  ) {
    const [app, plan] = await Promise.all([
      AppModel.findOne({ $or: [{ _id: dto.appId }, { slug: dto.appId }] })
        .lean()
        .then((a) => a as any),
      PlanModel.findById(dto.planId)
        .lean()
        .then((p) => p as any),
    ]);
    if (!app) throw new AppError('NOT_FOUND', 'App not found', 404);
    if (app.status === 'DISABLED') {
      throw new AppError('APP_DISABLED', 'This app is not available', 400);
    }
    // DRAFT apps are admin-only so marketplace entries can be tested before publish.
    if (app.status === 'DRAFT' && opts.role !== 'ADMIN') {
      throw new AppError('APP_DRAFT', 'This app is not published yet', 403);
    }
    if (!plan || plan.status !== 'ACTIVE') {
      throw new AppError('NOT_FOUND', 'Plan not found', 404);
    }

    const rec = await this.check(dto.appId, dto.planId);
    if (!rec.ok) {
      throw new AppError('PLAN_TOO_SMALL', rec.reason || 'Plan too small for this app', 400, {
        recommendedPlanId: rec.recommendedPlanId,
      });
    }

    const user = await UserModel.findById(userId);
    if (!user) throw new AppError('NOT_FOUND', 'User not found', 404);

    // The app may need services beyond its own containers (a database, a
    // cache). The customer either brings their own connection string or asks
    // us to host it for a monthly fee — resolve that before we queue anything.
    const deps = this.resolveDependencies((app.dependencies ?? []) as AppDependency[], dto);

    const incusName = `cluster-${userId.slice(0, 8)}-${app.slug}`;
    const domain = `${app.slug}-${userId.slice(0, 8)}.nairacloud.app`;

    const appId = String(app._id);
    const image = (app.slug ?? 'ubuntu-24.04') as string;
    const cluster = await ClusterModel.create({
      userId,
      appId,
      planId: dto.planId,
      image,
      status: ClusterStatus.PROVISIONING,
      incusName,
      domain,
      envEnc: deps.envEnc,
      managedServices: deps.managedServices,
      monthlyExtraUsd: deps.monthlyExtraUsd,
      monthlyTotalUsd: (plan.priceNgn ?? 0) + deps.monthlyExtraUsd,
    });

    await this.clustersQueue.add(
      JOBS.CLUSTER_PROVISION,
      {
        clusterId: cluster.id,
        appId,
        planId: dto.planId,
        userId,
        incusName,
        domain,
      },
      { attempts: 3, backoff: { type: 'exponential', delay: 10_000 } },
    );

    return {
      cluster,
      recommendation: { ok: true, expected: rec.expected },
      dependencies: {
        managedServices: deps.managedServices,
        monthlyExtraUsd: deps.monthlyExtraUsd,
      },
    };
  }

  /**
   * Resolve an app's declared dependencies into what we persist on the cluster.
   *
   * Every dependency is either supplied by the customer (`dto.env[envKey]`, kept
   * encrypted at rest) or delegated to NairaCloud (`dto.managedServices`, billed
   * at `managedPriceUsd`/month). A required dependency with neither is rejected
   * so a cluster is never queued for provisioning half-configured.
   */
  private resolveDependencies(
    deps: AppDependency[],
    dto: { env?: Record<string, string>; managedServices?: string[] },
  ): { envEnc: Record<string, string>; managedServices: string[]; monthlyExtraUsd: number } {
    const provided = dto.env ?? {};
    const requestedManaged = new Set(dto.managedServices ?? []);
    const managedServices: string[] = [];
    const envEnc: Record<string, string> = {};
    let monthlyExtraUsd = 0;

    for (const dep of deps) {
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
        continue;
      }

      const value = provided[dep.envKey];
      if (value) {
        const encKey = this.config.get<string>('ONBOARD_ENC_KEY') || '';
        if (!encKey) {
          throw new AppError(
            'CONFIG_ERROR',
            'ONBOARD_ENC_KEY is not configured, so dependency secrets cannot be stored',
            500,
          );
        }
        envEnc[dep.envKey] = aes256GcmEncrypt(value, encKey);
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

    return { envEnc, managedServices, monthlyExtraUsd };
  }

  /** List clusters for a user. */
  async listClusters(userId: string) {
    const clusters = await ClusterModel.find({ userId }).sort({ createdAt: -1 }).lean();
    return (clusters as any[]).map((c) => ({ ...c, id: String(c._id) }));
  }

  /** Get a cluster (owner only). */
  async getCluster(userId: string, id: string) {
    const cluster = await ClusterModel.findOne({ _id: id, userId })
      .lean()
      .then((c) => c as any);
    if (!cluster) throw new AppError('NOT_FOUND', 'Cluster not found', 404);
    return { ...cluster, id: String(cluster._id) };
  }

  /** Start a stopped cluster. */
  async startCluster(userId: string, id: string) {
    const cluster = await this.getCluster(userId, id);
    if (cluster.status === ClusterStatus.RUNNING) return cluster;
    await ClusterModel.updateOne(
      { _id: id },
      { $set: { status: ClusterStatus.PROVISIONING, updatedAt: new Date() } },
    );
    await this.clustersQueue.add(JOBS.CLUSTER_PROVISION, {
      clusterId: id,
      appId: cluster.appId,
      planId: cluster.planId,
      userId,
      incusName: cluster.incusName,
      domain: cluster.domain,
      action: 'start',
    });
    return { ...cluster, status: ClusterStatus.PROVISIONING };
  }

  /** Stop a running cluster. */
  async stopCluster(userId: string, id: string) {
    const cluster = await this.getCluster(userId, id);
    if (cluster.status === ClusterStatus.STOPPED) return cluster;
    await ClusterModel.updateOne(
      { _id: id },
      { $set: { status: ClusterStatus.STOPPED, updatedAt: new Date() } },
    );
    return { ...cluster, status: ClusterStatus.STOPPED };
  }

  /** Rebuild a cluster. */
  async rebuildCluster(userId: string, id: string, image?: string) {
    const cluster = await this.getCluster(userId, id);
    const newImage = image ?? cluster.image ?? 'ubuntu-24.04';
    await ClusterModel.updateOne(
      { _id: id },
      { $set: { status: ClusterStatus.PROVISIONING, image: newImage, updatedAt: new Date() } },
    );
    await this.clustersQueue.add(JOBS.CLUSTER_PROVISION, {
      clusterId: id,
      appId: cluster.appId,
      planId: cluster.planId,
      userId,
      incusName: cluster.incusName,
      domain: cluster.domain,
      image: newImage,
      action: 'rebuild',
    });
    return { ...cluster, status: ClusterStatus.PROVISIONING, image: newImage };
  }

  /** Delete a cluster. */
  async deleteCluster(userId: string, id: string) {
    const cluster = await this.getCluster(userId, id);
    await ClusterModel.updateOne(
      { _id: id },
      { $set: { status: ClusterStatus.DELETING, updatedAt: new Date() } },
    );
    return { deleted: true, id };
  }
}
