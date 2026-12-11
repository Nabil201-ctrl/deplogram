import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { Job } from 'bullmq';
import { QUEUES } from '@nairacloud/common';
import { ClusterModel, ClusterStatus } from '@nairacloud/mongoose';

/**
 * Compatibility drain for jobs created before the legacy cluster API was
 * retired. Never report RUNNING for a record that has no real Instance behind
 * it. New marketplace workloads must use the Instances provisioning queue.
 */
@Processor(QUEUES.CLUSTERS, { concurrency: 5 })
export class ClusterProcessor extends WorkerHost {
  private readonly logger = new Logger(ClusterProcessor.name);

  async process(job: Job<{ clusterId?: string }>): Promise<void> {
    const clusterId = job.data?.clusterId;
    if (!clusterId) {
      this.logger.warn(`discarding legacy cluster job without clusterId: job=${job.id ?? 'unknown'}`);
      return;
    }

    await ClusterModel.updateOne(
      { _id: clusterId, status: { $nin: [ClusterStatus.DELETED, ClusterStatus.FAILED] } },
      { $set: { status: ClusterStatus.FAILED, updatedAt: new Date() } },
    );
    this.logger.warn(
      `legacy cluster job ${job.id ?? 'unknown'} rejected for cluster=${clusterId}; provision a real NairaCloud Instance instead`,
    );
  }
}
