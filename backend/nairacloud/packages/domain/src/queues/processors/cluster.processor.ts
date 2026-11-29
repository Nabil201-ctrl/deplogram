import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { Job } from 'bullmq';
import { QUEUES, JOBS } from '@nairacloud/common';
import { AppModel, ClusterModel, ClusterStatus, PlanModel } from '@nairacloud/mongoose';

@Processor(QUEUES.CLUSTERS, { concurrency: 5 })
export class ClusterProcessor extends WorkerHost {
  private readonly logger = new Logger(ClusterProcessor.name);

  async process(job: Job): Promise<void> {
    const { clusterId, appId, planId, userId, incusName, domain, action, image } = job.data as {
      clusterId: string;
      appId: string;
      planId: string;
      userId: string;
      incusName: string;
      domain: string;
      action?: string;
      image?: string;
    };

    this.logger.log(
      `cluster job started: cluster=${clusterId} app=${appId} action=${action ?? 'provision'} image=${image ?? 'none'}`,
    );

    try {
      if (action === 'start') {
        await this.startCluster(clusterId);
        return;
      }

      if (action === 'rebuild') {
        await this.rebuildCluster(clusterId, image);
        return;
      }

      await this.provisionCluster(clusterId, appId, planId, userId, incusName, domain);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.error(`cluster job failed: cluster=${clusterId} error=${message}`);
      await ClusterModel.updateOne(
        { _id: clusterId },
        { $set: { status: ClusterStatus.FAILED, updatedAt: new Date() } },
      );
      throw err;
    }
  }

  private async provisionCluster(
    clusterId: string,
    appId: string,
    planId: string,
    userId: string,
    incusName: string,
    domain: string,
  ): Promise<void> {
    const [app, plan] = await Promise.all([
      AppModel.findById(appId).lean(),
      PlanModel.findById(planId).lean(),
    ]);
    if (!app || !plan) {
      throw new Error('App or plan not found');
    }

    // Marketplace apps deploy as Instances (imageType=app) with HTTPS on
    // hostname.nairacloud.xyz. The separate Cluster stub path is retired —
    // do not mark RUNNING with a fake IP.
    await ClusterModel.updateOne(
      { _id: clusterId },
      {
        $set: {
          status: ClusterStatus.FAILED,
          updatedAt: new Date(),
        },
      },
    );
    this.logger.warn(
      `cluster ${clusterId} app=${appId}: use /dashboard/instances/new?imageType=app (domain was ${domain})`,
    );
    throw new Error('Cluster provision retired: deploy marketplace apps from Instances');
  }

  private async startCluster(clusterId: string): Promise<void> {
    await ClusterModel.updateOne(
      { _id: clusterId },
      { $set: { status: ClusterStatus.RUNNING, updatedAt: new Date() } },
    );
    this.logger.log(`cluster started: cluster=${clusterId}`);
  }

  /** Rebuild a cluster: mark PROVISIONING, persist the new image, then mark RUNNING. */
  private async rebuildCluster(clusterId: string, image?: string): Promise<void> {
    await ClusterModel.updateOne(
      { _id: clusterId },
      {
        $set: {
          status: ClusterStatus.PROVISIONING,
          image: image ?? undefined,
          updatedAt: new Date(),
        },
      },
    );
    this.logger.log(`cluster rebuild started: cluster=${clusterId} image=${image ?? 'unchanged'}`);
    await ClusterModel.updateOne(
      { _id: clusterId },
      { $set: { status: ClusterStatus.RUNNING, updatedAt: new Date() } },
    );
    this.logger.log(`cluster rebuilt: cluster=${clusterId} image=${image ?? 'unchanged'}`);
  }
}
