import { Injectable } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import type { Queue } from 'bullmq';
import { JOBS, QUEUES } from '@nairacloud/common';
import { releaseJobId } from './release-job.contract';
import type { DeployReleaseJob } from './release-job.contract';

export const RELEASE_JOB_DISPATCHER = Symbol('RELEASE_JOB_DISPATCHER');

export interface ReleaseJobDispatcher {
  dispatchRelease(input: Omit<DeployReleaseJob, 'schemaVersion' | 'idempotencyKey'>): Promise<void>;
}

/** BullMQ implementation; the interface permits a native Deplogram dispatcher later. */
@Injectable()
export class BullMqReleaseJobDispatcher implements ReleaseJobDispatcher {
  constructor(@InjectQueue(QUEUES.BUILDS) private readonly queue: Queue<DeployReleaseJob>) {}

  async dispatchRelease(input: Omit<DeployReleaseJob, 'schemaVersion' | 'idempotencyKey'>): Promise<void> {
    const jobId = releaseJobId(input.releaseId);
    const existing = await this.queue.getJob(jobId);
    if (existing) {
      const state = await existing.getState();
      if (['waiting', 'active', 'delayed', 'waiting-children', 'prioritized'].includes(state)) return;
      // Completed/failed jobs are not valid dedupe barriers: a failed release
      // may be explicitly retried, while active work must never be duplicated.
      await existing.remove();
    }

    await this.queue.add(
      JOBS.DEPLOY_RELEASE,
      { ...input, schemaVersion: 1, idempotencyKey: jobId },
      {
        jobId,
        attempts: 20,
        backoff: { type: 'exponential', delay: 5_000 },
        removeOnComplete: true,
        removeOnFail: false,
      },
    );
  }
}
