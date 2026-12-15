import { DelayedError, type Job } from 'bullmq';

/** Only raised before obtaining the per-instance activation lock. */
export class ReleaseContentionError extends Error {}

export class WorkspaceAdmissionBusyError extends ReleaseContentionError {
  constructor() {
    super('Workspace deployment capacity is currently occupied');
    this.name = 'WorkspaceAdmissionBusyError';
  }
}

export class ReleaseLockBusyError extends ReleaseContentionError {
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
  error: ReleaseContentionError,
): Promise<never> {
  // Never transition without ownership of the queue job.
  if (!token) throw error;
  const base = error instanceof WorkspaceAdmissionBusyError ? 5_000 : 3_000;
  const delay = base + Math.floor(Math.random() * base);
  await job.moveToDelayed(Date.now() + delay, token);
  // BullMQ treats this as a deliberate delay, not a failure/completion.
  throw new DelayedError();
}
