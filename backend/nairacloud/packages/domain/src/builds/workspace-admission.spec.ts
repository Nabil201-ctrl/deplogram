import { DelayedError } from 'bullmq';
import { JOBS } from '@nairacloud/common';
import { InstanceModel } from '@nairacloud/mongoose';
import { BuildQueueProcessor } from './build-queue.processor';
import { ReleaseLockBusyError } from './release-contention';
import { acquireWorkspaceSlot, workspaceAdmissionKey, workspaceBuildConcurrency, WORKSPACE_LEASE_MS, type WorkspaceSlot } from './workspace-admission';

// Model MongoDB's atomic conditional upsert and unique _id constraint.
// Each independent acquisition shares the same store, as separate workers do.
function store() {
  const docs = new Map<string, WorkspaceSlot>();
  const updateOne = jest.fn(async (filter, update, options?) => {
    const old = docs.get(filter._id);
    const expires = filter.expiresAt;
    const matches = old && (!filter.token || old.token === filter.token)
      && (expires.$lte ? old.expiresAt <= expires.$lte : old.expiresAt > expires.$gt);
    if (matches) {
      docs.set(filter._id, { ...old, ...update.$set });
      return { matchedCount: 1, upsertedCount: 0 };
    }
    if (!options?.upsert) return { matchedCount: 0, upsertedCount: 0 };
    if (old) throw Object.assign(new Error('Duplicate key'), { code: 11000 });
    docs.set(filter._id, { _id: filter._id, ...update.$set });
    return { matchedCount: 0, upsertedCount: 1 };
  });
  const deleteOne = jest.fn(async (filter) => {
    if (docs.get(filter._id)?.token === filter.token) docs.delete(filter._id);
    return { deletedCount: 1 };
  });
  const slots = { updateOne, deleteOne };
  const warn = jest.fn();
  return {
    docs, slots, warn,
    acquire: (key: string, limit = 2) => acquireWorkspaceSlot(slots as never, key, limit, warn),
  };
}

describe('distributed workspace release admission', () => {
  afterEach(() => { jest.useRealTimers(); jest.restoreAllMocks(); });
  it('validates the configurable limit and defaults to two', () => {
    expect(workspaceBuildConcurrency()).toBe(2);
    expect(workspaceBuildConcurrency('5')).toBe(5);
    for (const value of ['0', '21', '2.5', 'NaN']) {
      expect(() => workspaceBuildConcurrency(value)).toThrow('BUILD_WORKSPACE_CONCURRENCY');
    }
  });
  it('derives identity from persisted workspace, falls back to legacy owner and scopes partners', () => {
    const key = workspaceAdmissionKey({ workspaceId: 'workspace', userId: 'member' }, 'p');
    expect(key).toBe(workspaceAdmissionKey({ userId: 'workspace' }, 'p'));
    expect(key).not.toBe(workspaceAdmissionKey({ workspaceId: 'other', userId: 'member' }, 'p'));
    expect(key).not.toBe(workspaceAdmissionKey({ userId: 'workspace' }, 'other-partner'));
    expect(workspaceAdmissionKey({}, 'p')).not.toBe(workspaceAdmissionKey({ userId: 'p' }, 'p'));
  });
  it('bounds concurrent acquisitions and leaves capacity for other owners', async () => {
    const s = store();
    const leases = await Promise.all(Array.from({ length: 12 }, () => s.acquire('a')));
    expect(leases.filter(Boolean)).toHaveLength(2);
    const other = await s.acquire('b');
    expect(other).not.toBeNull();
    await leases.find(Boolean)!.release();
    const next = await s.acquire('a');
    expect(next).not.toBeNull();
    await Promise.all([...leases, other, next].map((lease) => lease?.release()));
    expect(s.docs.size).toBe(0);
  });
  it('renewals keep a live lease occupied and expired leases can be reclaimed safely', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-01-01'));
    const s = store();
    const original = await s.acquire('a', 1);
    await jest.advanceTimersByTimeAsync(30_000);
    expect(s.docs.get('a:0')!.expiresAt.getTime()).toBe(Date.now() + WORKSPACE_LEASE_MS);
    expect(await s.acquire('a', 1)).toBeNull();
    // A clock jump models a worker that was suspended past its expiration.
    jest.setSystemTime(Date.now() + WORKSPACE_LEASE_MS + 1);
    const replacement = await s.acquire('a', 1);
    expect(replacement).not.toBeNull();
    await original!.release();
    expect(await s.acquire('a', 1)).toBeNull();
    await replacement!.release();
    expect(s.docs.size).toBe(0);
  });
  it('does not interpret a database outage as ordinary contention', async () => {
    const s = store();
    s.slots.updateOne.mockRejectedValueOnce(new Error('database unavailable'));
    await expect(s.acquire('a')).rejects.toThrow('database unavailable');
  });
  it('a cleanup failure is logged and does not override the deployment result', async () => {
    const s = store();
    const lease = await s.acquire('a');
    s.slots.deleteOne.mockRejectedValueOnce(new Error('database unavailable'));
    await expect(lease!.release()).resolves.toBeUndefined();
    expect(s.warn).toHaveBeenCalledTimes(1);
  });
});

describe('workspace admission worker integration', () => {
  afterEach(() => jest.restoreAllMocks());
  function fixture() {
    const instance = { _id: 'guest', workspaceId: 'workspace' };
    jest.spyOn(InstanceModel, 'findOne').mockReturnValue({ lean: async () => instance } as never);
    const release = { _id: 'release', instanceId: 'guest', status: 'PENDING' };
    const lease = { release: jest.fn().mockResolvedValue(undefined) };
    const releases = {
      findForWorker: jest.fn().mockResolvedValue(release),
      acquireWorkspaceAdmission: jest.fn().mockResolvedValue(lease),
    };
    const activateRelease = jest.fn().mockResolvedValue(undefined);
    const worker = Object.create(BuildQueueProcessor.prototype) as BuildQueueProcessor;
    const logger = { warn: jest.fn(), error: jest.fn() };
    Object.assign(worker, { releases, activateRelease, logger });
    const job = {
      id: 'deplogram-release-release', name: JOBS.DEPLOY_RELEASE,
      data: { releaseId: 'release', partnerId: 'partner' }, opts: { attempts: 3 },
      attemptsMade: 0, moveToDelayed: jest.fn().mockResolvedValue(undefined),
    };
    return { instance, release, lease, releases, activateRelease, worker, logger, job };
  }
  it('defers a saturated workspace without activating or failing the release', async () => {
    const f = fixture();
    f.releases.acquireWorkspaceAdmission.mockResolvedValue(null);
    jest.spyOn(Date, 'now').mockReturnValue(100_000);
    jest.spyOn(Math, 'random').mockReturnValue(0.5);
    await expect(f.worker.process(f.job as never, 'queue-token')).rejects.toBeInstanceOf(DelayedError);
    expect(f.releases.acquireWorkspaceAdmission).toHaveBeenCalledWith(f.instance, 'partner', expect.any(Function));
    expect(f.job.moveToDelayed).toHaveBeenCalledWith(107_500, 'queue-token');
    expect(f.activateRelease).not.toHaveBeenCalled();
    expect(f.logger.error).not.toHaveBeenCalled();
  });
  it('releases the workspace slot even if the instance lock is contended', async () => {
    const f = fixture();
    f.activateRelease.mockRejectedValueOnce(new ReleaseLockBusyError());
    await expect(f.worker.process(f.job as never, 'queue-token')).rejects.toBeInstanceOf(DelayedError);
    expect(f.lease.release).toHaveBeenCalledTimes(1);
  });
  it('releases after a successful activation', async () => {
    const f = fixture();
    await f.worker.process(f.job as never, 'queue-token');
    expect(f.activateRelease).toHaveBeenCalledWith(f.release, f.instance, 'partner', false);
    expect(f.lease.release).toHaveBeenCalledTimes(1);
  });
});
