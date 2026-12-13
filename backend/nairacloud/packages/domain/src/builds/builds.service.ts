import { Injectable, Logger } from '@nestjs/common';
import { AppError } from '@nairacloud/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { BuildJobModel, InstanceModel, PlanModel, PartnerProgramModel } from '@nairacloud/mongoose';
import { JOBS, QUEUES } from '@nairacloud/common';

@Injectable()
export class BuildsService {
  private readonly logger = new Logger(BuildsService.name);

  constructor(@InjectQueue(QUEUES.BUILDS) private readonly builds: Queue) {}

  async triggerBuild(
    input: {
      partnerId: string;
      deploymentId: string;
      branch: string;
      ref: string;
      instanceId?: string;
      planId?: string;
      image?: string;
      command?: string;
    },
    partnerEmail: string,
    partnerName: string,
  ): Promise<{ id: string; status: string; logStreamId: string }> {
    if (input.instanceId && !(await InstanceModel.exists({
      _id: input.instanceId, partnerId: input.partnerId, deletedAt: null,
    }))) {
      throw new AppError('INSTANCE_NOT_FOUND', 'Build target not found for this partner.', 404);
    }
    const existing = (await BuildJobModel.findOne({
      partnerId: input.partnerId,
      deploymentId: input.deploymentId,
    }).lean()) as unknown as any;
    if (existing && ['PENDING', 'RUNNING'].includes(existing.status)) {
      throw new AppError(
        'BUILD_IN_PROGRESS',
        'A build for this deployment is already in progress',
        409,
      );
    }

    let plan = null;
    if (input.planId) {
      plan = (await PlanModel.findById(input.planId).lean()) as unknown as any;
      if (!plan) {
        throw new AppError('PLAN_NOT_FOUND', 'Plan not found', 404);
      }
    } else {
      // Default to the cheapest active plan so a partner can trigger a build
      // without specifying a plan every time.
      plan = (await PlanModel.findOne({ status: 'ACTIVE' })
        .sort({ sortOrder: 1 })
        .lean()) as unknown as any;
      if (!plan) {
        throw new AppError('PLAN_UNAVAILABLE', 'No active plan available for build', 400);
      }
    }

    const build = await BuildJobModel.create({
      partnerId: input.partnerId,
      deploymentId: input.deploymentId,
      userId: input.partnerId,
      instanceId: input.instanceId || null,
      branch: input.branch,
      ref: input.ref,
      command: input.command,
      image: input.image,
      plan: plan
        ? {
            id: String(plan._id),
            name: plan.name,
            cpu: plan.cpu,
            ramMb: plan.ramMb,
            storageGb: plan.storageGb,
            priceNgn: plan.priceNgn,
          }
        : null,
      status: 'PENDING',
      logStreamId: 'pending',
      partnerEmail,
      partnerName,
    });

    await this.builds.add(
      JOBS.BUILD_RUN,
      { buildId: build._id, instanceId: input.instanceId },
      {
        attempts: 3,
        backoff: { type: 'exponential', delay: 3000 },
        removeOnComplete: true,
        removeOnFail: false,
      },
    );

    this.logger.log(`build triggered: build=${build._id} deployment=${input.deploymentId}`);
    return { id: String(build._id), status: 'PENDING', logStreamId: build.logStreamId };
  }

  async getBuild(buildId: string, partnerId: string): Promise<any> {
    const build = (await BuildJobModel.findOne({
      _id: buildId,
      partnerId,
    }).lean()) as unknown as any;
    if (!build) {
      throw new AppError('NOT_FOUND', 'Build not found', 404);
    }
    return {
      id: String(build._id),
      deploymentId: build.deploymentId ?? null,
      instanceId: build.instanceId ?? null,
      branch: build.branch,
      ref: build.ref,
      command: build.command,
      image: build.image,
      status: build.status,
      logStreamId: build.logStreamId,
      stdout: build.stdout ?? '',
      exitCode: build.exitCode,
      error: build.error ?? null,
      startedAt: build.startedAt?.toISOString?.() ?? null,
      completedAt: build.completedAt?.toISOString?.() ?? null,
      createdAt: build.createdAt?.toISOString?.() ?? null,
    };
  }

  async listBuilds(
    partnerId: string,
    page: number,
    limit: number,
    q?: { status?: string; deploymentId?: string },
  ) {
    const match: Record<string, unknown> = { partnerId };
    if (q?.status) match.status = q.status;
    if (q?.deploymentId) match.deploymentId = q.deploymentId;
    const [total, rows] = await Promise.all([
      BuildJobModel.countDocuments(match),
      BuildJobModel.find(match)
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
    ]);
    return {
      items: (rows as any[]).map((b) => ({
        id: String(b._id),
        deploymentId: b.deploymentId ?? null,
        instanceId: b.instanceId ?? null,
        branch: b.branch,
        ref: b.ref,
        status: b.status,
        createdAt: b.createdAt?.toISOString?.() ?? null,
      })),
      meta: { page, limit, total },
    };
  }

  async cancelBuild(buildId: string, partnerId: string): Promise<{ canceled: boolean }> {
    const build = await BuildJobModel.findOne({ _id: buildId, partnerId });
    if (!build) {
      throw new AppError('NOT_FOUND', 'Build not found', 404);
    }
    if (['SUCCESS', 'FAILED', 'CANCELED'].includes(build.status)) {
      return { canceled: false };
    }
    await BuildJobModel.updateOne(
      { _id: buildId },
      { $set: { status: 'CANCELED', updatedAt: new Date() } },
    );
    return { canceled: true };
  }
}
