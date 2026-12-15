import { DelayedError } from 'bullmq';
import { JOBS } from '@nairacloud/common';
import { BuildQueueProcessor } from './build-queue.processor';
import { deferContendedRelease, ReleaseLockBusyError } from './release-contention';

describe('release contention scheduling', () => {
  afterEach(() => jest.restoreAllMocks());

  it('moves a locked release into the delayed queue without spending a failed attempt', async () => {
    jest.spyOn(Date, 'now').mockReturnValue(100_000);
    jest.spyOn(Math, 'random').mockReturnValue(0.5);
    const moveToDelayed = jest.fn().mockResolvedValue(undefined);
    await expect(deferContendedRelease({ moveToDelayed }, 'job-lock', new ReleaseLockBusyError()))
      .rejects.toBeInstanceOf(DelayedError);
    expect(moveToDelayed).toHaveBeenCalledWith(104_500, 'job-lock');
  });

  it('does not delay when the worker has no queue ownership token', async () => {
    const moveToDelayed = jest.fn();
    const error = new ReleaseLockBusyError();
    await expect(deferContendedRelease({ moveToDelayed }, undefined, error)).rejects.toBe(error);
    expect(moveToDelayed).not.toHaveBeenCalled();
  });

  it('does not hide Redis delay-transition failures', async () => {
    const moveToDelayed = jest.fn().mockRejectedValue(new Error('Redis unavailable'));
    await expect(deferContendedRelease({ moveToDelayed }, 'token', new ReleaseLockBusyError()))
      .rejects.toThrow('Redis unavailable');
  });

  it('does not mark a blocked release failed or run failure cleanup', async () => {
    const worker = Object.create(BuildQueueProcessor.prototype) as BuildQueueProcessor;
    const error = new ReleaseLockBusyError();
    const logger = { error: jest.fn() };
    const releases = { updateInProgress: jest.fn() };
    Object.assign(worker, { runReleaseDeployment: jest.fn().mockRejectedValue(error), releases, logger });
    const job = {
      id: 'deplogram-release-release',
      name: JOBS.DEPLOY_RELEASE,
      data: { releaseId: 'release', partnerId: 'partner' },
      opts: { attempts: 3 },
      attemptsMade: 0,
      moveToDelayed: jest.fn().mockResolvedValue(undefined),
    };
    await expect(worker.process(job as never, 'queue-token')).rejects.toBeInstanceOf(DelayedError);
    expect(job.moveToDelayed).toHaveBeenCalledTimes(1);
    expect(releases.updateInProgress).not.toHaveBeenCalled();
    expect(logger.error).not.toHaveBeenCalled();
  });
});
