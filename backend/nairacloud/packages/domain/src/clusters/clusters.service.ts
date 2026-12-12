import { Injectable } from '@nestjs/common';
import { ALLOWED_APP_IMAGES, AppError } from '@nairacloud/common';
import {
  AppModel,
  ClusterModel,
  ClusterStatus,
  PlanModel,
  UserModel,
  InstanceModel,
  InstanceStatus,
} from '@nairacloud/mongoose';
import { AiChatService } from '../support/ai-chat.service';
import { InstancesService } from '../instances/instances.service';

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
  /** Advice is deterministic per app+plan pair, so cache it to avoid repeat model calls. */
  private readonly adviceCache = new Map<string, string>();

  constructor(
    private readonly ai: AiChatService,
    private readonly instances: InstancesService,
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
    const [legacyInUse, instanceInUse] = await Promise.all([
      ClusterModel.countDocuments({
        appId,
        status: { $nin: [ClusterStatus.DELETED, ClusterStatus.FAILED] },
      }),
      InstanceModel.countDocuments({
        image: app.slug,
        deletedAt: null,
        status: { $nin: [InstanceStatus.DELETED, InstanceStatus.DELETING] },
      }),
    ]);
    const inUse = legacyInUse + instanceInUse;
    if (inUse > 0) {
      throw new AppError(
        'APP_IN_USE',
        `App has ${inUse} active instance(s). Set status DISABLED instead of deleting.`,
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

  /**
   * Provision a marketplace app as a real NairaCloud Instance. The legacy
   * cluster API is retained as a compatibility facade; the returned id is
   * the underlying Instance id and every lifecycle action delegates to it.
   */
  async createCluster(
    userId: string,
    dto: { appId: string; planId: string; env?: Record<string, string>; managedServices?: string[] },
    opts: { role?: string; orgId?: string } = {},
  ) {
    const [app, plan, user] = await Promise.all([
      AppModel.findOne({ $or: [{ _id: dto.appId }, { slug: dto.appId }] })
        .lean<{ status: string; slug: string; dependencies?: Array<{ key: string; managedPriceUsd?: number }> }>(),
      PlanModel.findById(dto.planId).lean<{ status: string }>(),
      UserModel.findById(userId).lean<{ orgId?: string; organizationId?: string }>(),
    ]);
    if (!app) throw new AppError('NOT_FOUND', 'App not found', 404);
    if (app.status === 'DISABLED') throw new AppError('APP_DISABLED', 'This app is not available', 400);
    if (!(ALLOWED_APP_IMAGES as readonly string[]).includes(String(app.slug))) {
      throw new AppError('APP_IMAGE_UNAVAILABLE', 'This marketplace app has no provisionable NairaCloud image', 400);
    }
    if (app.status === 'DRAFT' && opts.role !== 'ADMIN') {
      throw new AppError('APP_DRAFT', 'This app is not published yet', 403);
    }
    if (!plan || plan.status !== 'ACTIVE') throw new AppError('NOT_FOUND', 'Plan not found', 404);
    if (!user) throw new AppError('NOT_FOUND', 'User not found', 404);

    const recommendation = await this.check(dto.appId, dto.planId);
    if (!recommendation.ok) {
      throw new AppError('PLAN_TOO_SMALL', recommendation.reason || 'Plan too small for this app', 400, {
        recommendedPlanId: recommendation.recommendedPlanId,
      });
    }

    const organizationId = opts.orgId || String(user.orgId ?? user.organizationId ?? '');
    if (!organizationId) {
      throw new AppError('ORGANIZATION_REQUIRED', 'An organization is required to provision this instance', 400);
    }

    const result = await this.instances.create(userId, organizationId, {
      planId: dto.planId,
      image: String(app.slug),
      imageType: 'app',
      authMethod: 'password',
      env: dto.env,
      managedServices: dto.managedServices,
    });

    if (!result) throw new AppError('PROVISIONING_UNAVAILABLE', 'No instance was returned for this marketplace app', 503);

    const managed = new Set(dto.managedServices ?? []);
    const monthlyExtraUsd = (app.dependencies ?? [])
      .filter((dependency) => managed.has(dependency.key))
      .reduce((total, dependency) => total + Number(dependency.managedPriceUsd ?? 0), 0);

    return {
      cluster: result.instance,
      next: result.next,
      recommendation: { ok: true, expected: recommendation.expected },
      dependencies: {
        managedServices: dto.managedServices ?? [],
        monthlyExtraUsd,
      },
    };
  }

  /** Marketplace clusters are real NairaCloud app instances. */
  async listClusters(userId: string) {
    const result = await this.instances.list(userId, 1, 100);
    return result.items.filter((instance: any) =>
      (ALLOWED_APP_IMAGES as readonly string[]).includes(String(instance.image ?? instance.os)),
    );
  }

  async getCluster(userId: string, id: string, role?: string) {
    const instance = await this.instances.get(userId, id, role);
    if (!(ALLOWED_APP_IMAGES as readonly string[]).includes(String((instance as any).image))) {
      throw new AppError('NOT_FOUND', 'Marketplace instance not found', 404);
    }
    return instance;
  }

  async startCluster(userId: string, id: string, role?: string) {
    await this.getCluster(userId, id, role);
    return this.instances.start(userId, id, role);
  }

  async stopCluster(userId: string, id: string, role?: string) {
    await this.getCluster(userId, id, role);
    return this.instances.stop(userId, id, role);
  }

  async rebuildCluster(userId: string, id: string, image?: string, role?: string) {
    const instance = await this.getCluster(userId, id, role);
    const targetImage = image ?? String((instance as any).image);
    if (!(ALLOWED_APP_IMAGES as readonly string[]).includes(targetImage)) {
      throw new AppError('INVALID_IMAGE_TYPE', 'Rebuild image must be an available marketplace app', 400);
    }
    return this.instances.rebuild(userId, id, targetImage, role);
  }

  async deleteCluster(userId: string, id: string, role?: string) {
    await this.getCluster(userId, id, role);
    return this.instances.remove(userId, id, role);
  }

}