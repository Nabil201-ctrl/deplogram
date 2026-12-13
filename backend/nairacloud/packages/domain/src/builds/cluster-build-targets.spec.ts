import { InstanceModel } from '@nairacloud/mongoose';
import { BuildQueueProcessor } from './build-queue.processor';

describe('queued build cluster ownership', () => {
  afterEach(() => jest.restoreAllMocks());

  function fixture() {
    const runBuild = Object.create(BuildQueueProcessor.prototype) as {
      runBuild(buildId: string, instanceId?: string): Promise<void>;
    };
    const failBuild = jest.fn().mockResolvedValue(undefined);
    const executeBuild = jest.fn().mockResolvedValue(undefined);
    const provisionOrRebuildBuildInstance = jest.fn();
    Object.assign(runBuild, {
      getBuild: jest.fn().mockResolvedValue({ instanceId: 'guest-1', partnerId: 'partner-1', plan: { id: 'plan-1' } }),
      failBuild,
      executeBuild,
      provisionOrRebuildBuildInstance,
    });
    return { runBuild, failBuild, executeBuild, provisionOrRebuildBuildInstance };
  }

  it('refuses a queue-supplied target different from the recorded cluster', async () => {
    const { runBuild, failBuild, executeBuild } = fixture();
    const lookup = jest.spyOn(InstanceModel, 'findOne');

    await runBuild.runBuild('build-1', 'guest-2');

    expect(failBuild).toHaveBeenCalledWith('build-1', 'Queue target does not match the recorded build target');
    expect(lookup).not.toHaveBeenCalled();
    expect(executeBuild).not.toHaveBeenCalled();
  });

  it('checks partner ownership before allowing cluster execution or rebuild', async () => {
    const { runBuild, failBuild, executeBuild, provisionOrRebuildBuildInstance } = fixture();
    const lookup = jest.spyOn(InstanceModel, 'findOne').mockReturnValue({ lean: async () => null } as never);

    await runBuild.runBuild('build-1', 'guest-1');

    expect(lookup).toHaveBeenCalledWith({ _id: 'guest-1', partnerId: 'partner-1', deletedAt: null });
    expect(failBuild).toHaveBeenCalledWith('build-1', 'Build target not found for this partner');
    expect(executeBuild).not.toHaveBeenCalled();
    expect(provisionOrRebuildBuildInstance).not.toHaveBeenCalled();
  });
});
