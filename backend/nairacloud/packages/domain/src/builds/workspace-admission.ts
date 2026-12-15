import { createHash, randomUUID } from 'node:crypto';
import type { Collection } from 'mongodb';

export const WORKSPACE_ADMISSION_COLLECTION = 'deplogramReleaseAdmissionSlots';
export const WORKSPACE_LEASE_MS = 5 * 60_000;
const HEARTBEAT_MS = 30_000;

export type WorkspaceOwner = { workspaceId?: string | null; userId?: string | null };
export type WorkspaceSlot = { _id: string; token: string; expiresAt: Date };
type SlotStore = Pick<Collection<WorkspaceSlot>, 'updateOne' | 'deleteOne'>;

export function workspaceBuildConcurrency(raw?: string): number {
  if (raw === undefined || raw.trim() === '') return 2;
  const count = Number(raw);
  if (!Number.isInteger(count) || count < 1 || count > 20) {
    throw new Error('BUILD_WORKSPACE_CONCURRENCY must be an integer from 1 to 20');
  }
  return count;
}

/** Only use owner fields from the persisted target instance, never job data. */
export function workspaceAdmissionKey(instance: WorkspaceOwner, partnerId: string): string {
  const owner = instance.workspaceId || instance.userId;
  return createHash('sha256')
    .update(JSON.stringify([partnerId, owner ? 'owner' : 'partner', owner || null]))
    .digest('hex');
}

export async function acquireWorkspaceSlot(
  slots: SlotStore,
  key: string,
  limit: number,
  warn: (message: string) => void,
): Promise<{ release(): Promise<void> } | null> {
  const token = randomUUID();
  for (let index = 0; index < limit; index++) {
    const _id = `${key}:${index}`;
    const now = new Date();
    try {
      // Mongo's unique _id makes an occupied slot's upsert fail atomically.
      // An expired slot can be reclaimed without waiting for TTL cleanup.
      const result = await slots.updateOne(
        { _id, expiresAt: { $lte: now } },
        { $set: { token, expiresAt: new Date(now.getTime() + WORKSPACE_LEASE_MS) } },
        { upsert: true },
      );
      if (!result.matchedCount && !result.upsertedCount) continue;
    } catch (error) {
      if ((error as { code?: number })?.code === 11000) continue;
      throw error;
    }

    let renewing = false;
    let released = false;
    const timer = setInterval(() => {
      if (renewing || released) return;
      renewing = true;
      const now = new Date();
      void slots.updateOne(
        { _id, token, expiresAt: { $gt: now } },
        { $set: { expiresAt: new Date(now.getTime() + WORKSPACE_LEASE_MS) } },
      ).then((result) => {
        if (!result.matchedCount && !released) warn('Workspace deployment admission lease was lost');
      }).catch(() => {
        if (!released) warn('Could not renew workspace deployment admission lease');
      }).finally(() => { renewing = false; });
    }, HEARTBEAT_MS);
    timer.unref?.();

    return {
      async release() {
        if (released) return;
        released = true;
        clearInterval(timer);
        // Never remove a replacement lease owned by another worker.
        // Cleanup failure cannot turn a successful deployment into a failure.
        try {
          await slots.deleteOne({ _id, token });
        } catch {
          warn('Could not release workspace deployment admission lease; it will expire');
        }
      },
    };
  }
  return null;
}
