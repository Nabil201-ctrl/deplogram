import { Injectable } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import type { Queue } from 'bullmq';
import { JOBS, QUEUES } from '@nairacloud/common';

/**
 * Versioned message contract shared by release orchestration and the worker.
 * partnerId is the workspace-bound NairaCloud service principal; the worker
 * must use it for every release and instance lookup.
 */
export type DeployReleaseJob = {
  schemaVersion: 1;
  releaseId: string;
  partnerId: string;
  idempotencyKey: string;
};

export const RELEASE_JOB_DISPATCHER = Symbol('RELEASE_JOB_DISPATCHER');

export interface ReleaseJobDispatcher {
  dispatchRelease(input: Omit<DeployReleaseJob, 'schemaVersion' | 'idempotencyKey'>): Promise<void>;
}

export const releaseJobId = (releaseId: string): string => `deplogram-release-${releaseId}`;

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
        attempts: 3,
        backoff: { type: 'exponential', delay: 5_000 },
        removeOnComplete: true,
        removeOnFail: false,
      },
    );
  }
}
