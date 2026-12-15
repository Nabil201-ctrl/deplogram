import { DelayedError, type Job } from 'bullmq';

/** Only raised before obtaining the per-instance activation lock. */
export class ReleaseLockBusyError extends Error {
  constructor() {
    super('Another deployment is already activating on this instance');
    this.name = 'ReleaseLockBusyError';
  }
}

/** Spread polling across contending workers without occupying build slots.
 * BullMQ's delayed transition requires the current job lock token and does
 * not consume an ordinary build failure attempt.
 */
export async function deferContendedRelease(
  job: Pick<Job, 'moveToDelayed'>,
  token: string | undefined,
  error: ReleaseLockBusyError,
): Promise<never> {
  // Never transition without ownership of the queue job.
  if (!token) throw error;
  const delay = 3_000 + Math.floor(Math.random() * 3_000);
  await job.moveToDelayed(Date.now() + delay, token);
  // BullMQ treats this as a deliberate delay, not a failure/completion.
  throw new DelayedError();
}
