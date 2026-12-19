import { BadGatewayException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';

import { NairaCloudDeploymentService } from './nairacloud-deployment.service.js';
import { MAX_SUBMISSION_ATTEMPTS } from './submission-backoff.js';

describe('NairaCloudDeploymentService release reconciliation', () => {
  it('clears a stale live flag when NairaCloud reports that a release was superseded', async () => {
    const deployment = {
      id: 'deployment_old',
      projectId: 'project_1',
      providerReleaseId: 'release_old',
      state: 'RUNNING',
      live: true,
    };
    const finishDeployment = vi.fn().mockResolvedValue(undefined);
    const unmarkLive = vi.fn().mockResolvedValue(undefined);
    const database = {
      engine: {
        finishDeployment,
        unmarkLive,
        currentWorkspace: vi.fn().mockResolvedValue({ id: 'workspace_1' }),
        getProject: vi.fn().mockResolvedValue(undefined),
        getDeployment: vi.fn().mockResolvedValue({ ...deployment, live: false }),
      },
    };
    const controlPlane = {
      getRelease: vi.fn().mockResolvedValue({
        id: 'release_old',
        status: 'SUPERSEDED',
        isActive: false,
        error: null,
      }),
    };
    const service = new NairaCloudDeploymentService(database as never, controlPlane as never, controlPlane as never);

    await service.sync(deployment as never, 'user_1');

    expect(finishDeployment).toHaveBeenCalledWith('deployment_old', 'RUNNING');
    expect(unmarkLive).toHaveBeenCalledWith('project_1', 'deployment_old');
  });

  it('does not clear a release that NairaCloud confirms is still active', async () => {
    const deployment = {
      id: 'deployment_current',
      projectId: 'project_1',
      providerReleaseId: 'release_current',
      state: 'RUNNING',
      live: true,
    };
    const unmarkLive = vi.fn().mockResolvedValue(undefined);
    const database = {
      engine: {
        finishDeployment: vi.fn().mockResolvedValue(undefined),
        unmarkLive,
        currentWorkspace: vi.fn().mockResolvedValue({ id: 'workspace_1' }),
        getProject: vi.fn().mockResolvedValue(undefined),
        markLive: vi.fn().mockResolvedValue(undefined),
        getDeployment: vi.fn().mockResolvedValue(deployment),
      },
    };
    const controlPlane = {
      getRelease: vi.fn().mockResolvedValue({
        id: 'release_current',
        status: 'ACTIVE',
        isActive: true,
        error: null,
      }),
    };
    const service = new NairaCloudDeploymentService(database as never, controlPlane as never, controlPlane as never);

    await service.sync(deployment as never, 'user_1');

    expect(unmarkLive).not.toHaveBeenCalled();
  });

  it('recovers a DEPLOY_FAILED deployment when its provider release has become active', async () => {
    const url = 'https://test-projects.nairacloud.xyz';
    const deployment = {
      id: 'deployment_recover',
      projectId: 'project_1',
      providerReleaseId: 'release_recover',
      state: 'DEPLOY_FAILED',
      url: null,
      live: false,
    };
    const finishDeployment = vi.fn().mockResolvedValue(undefined);
    const markLive = vi.fn().mockResolvedValue(undefined);
    const setDeploymentUrl = vi.fn().mockResolvedValue(undefined);
    const setProjectUrl = vi.fn().mockResolvedValue(undefined);
    const database = {
      engine: {
        finishDeployment,
        markLive,
        setDeploymentUrl,
        setProjectUrl,
        currentWorkspace: vi.fn().mockResolvedValue({ id: 'workspace_1' }),
        getDeployment: vi.fn().mockResolvedValue({
          ...deployment, state: 'RUNNING', live: true, url,
        }),
      },
    };
    const controlPlane = {
      getRelease: vi.fn().mockResolvedValue({
        id: 'release_recover',
        status: 'ACTIVE',
        isActive: true,
        url,
        instanceId: 'instance_1',
        routeLabel: 'web',
        error: null,
      }),
    };
    const service = new NairaCloudDeploymentService(
      database as never,
      controlPlane as never,
      { enabled: false } as never,
      {} as never,
      {} as never,
    );

    await expect(service.sync(deployment as never, 'user_1')).resolves.toMatchObject({
      state: 'RUNNING', live: true, url,
    });
    expect(setDeploymentUrl).toHaveBeenCalledWith('deployment_recover', url);
    expect(setProjectUrl).toHaveBeenCalledWith('project_1', url);
    expect(finishDeployment).toHaveBeenCalledWith('deployment_recover', 'RUNNING');
    expect(markLive).toHaveBeenCalledWith('project_1', 'deployment_recover');
  });
});

describe('NairaCloudDeploymentService submission recovery', () => {
  function fixture() {
    const deployment = { id: 'deploy_1', projectId: 'project_1', state: 'QUEUED', config: {}, providerReleaseId: null };
    const project = {
      id: 'project_1', name: 'Site', workspaceId: 'workspace_1', runtime: 'static',
      target: { provider: 'nairacloud', resourceId: 'resource_1' },
    };
    const deployments = {
      findOneAndUpdate: vi.fn().mockResolvedValue({ id: deployment.id }),
      updateOne: vi.fn().mockResolvedValue({ modifiedCount: 1 }),
    };
    const engine = {
      currentWorkspace: vi.fn().mockResolvedValue({ id: 'workspace_1' }),
      getProject: vi.fn().mockResolvedValue(project),
      getDeployment: vi.fn().mockResolvedValue(deployment),
      getInfrastructureResource: vi.fn(async (_workspaceId: string, id: string) => ({
        id, kind: 'instance', provider: 'nairacloud',
        legacyResourceId: id === 'resource_2' ? 'guest_2' : 'guest_1', status: 'running',
      })),
      updateInfrastructureResourceStatus: vi.fn(async (_workspaceId, id, status) => ({
        id, status, kind: 'instance', provider: 'nairacloud', legacyResourceId: 'guest_1',
      })),
      updateProject: vi.fn().mockResolvedValue(undefined),
      finishDeployment: vi.fn().mockResolvedValue(undefined),
      appendBuildLog: vi.fn().mockResolvedValue(undefined),
    };
    const controlPlane = { isInternalConfigured: () => true, getInstance: vi.fn(), actionInstance: vi.fn() };
    const allocate = vi.fn().mockResolvedValue({ resource: { id: 'resource_1', name: 'Cluster' } });
    const replaceUnhealthy = vi.fn().mockResolvedValue({ resource: { id: 'resource_2', name: 'Cluster 2' } });
    const service = new NairaCloudDeploymentService(
      { engine, getCollection: () => deployments } as never, controlPlane as never, {} as never,
      {} as never, { allocate, replaceUnhealthy, runtimeWarmupPending: vi.fn().mockReturnValue(false) } as never,
    );
    return { deployment, project, deployments, engine, controlPlane, allocate, replaceUnhealthy, service };
  }

  it.each(['STOPPING', 'WAITLISTED', 'BOOTING', 'REBUILDING', 'RESTARTING'])(
    'waits for a cluster in %s without issuing a start',
    async (status) => {
      const { service, deployment, project, engine, controlPlane } = fixture();
      controlPlane.getInstance.mockResolvedValue({ status });

      await expect(service.deploy('owner', project as never, deployment as never)).resolves.toEqual({
        releaseId: null, status: 'PROVISIONING',
      });
      expect(engine.updateInfrastructureResourceStatus).toHaveBeenCalledWith(
        'workspace_1', 'resource_1', 'provisioning',
      );
      expect(controlPlane.actionInstance).not.toHaveBeenCalled();
    },
  );

  it('shares an in-flight cluster readiness check across deployments in one workspace', async () => {
    const { service, deployment, project, controlPlane } = fixture();
    controlPlane.getInstance.mockResolvedValue({ status: 'CREATING' });

    await Promise.all([
      service.deploy('owner', project as never, deployment as never),
      service.deploy('owner', project as never, { ...deployment, id: 'deploy_2' } as never),
    ]);

    expect(controlPlane.getInstance).toHaveBeenCalledExactlyOnceWith('guest_1', 'workspace_1');
  });

  it('lets the active submission finish without a competing dashboard request', async () => {
    const { service, deployments, controlPlane, deployment, project } = fixture();
    deployments.findOneAndUpdate.mockResolvedValue(null);

    await expect(service.deploy('owner', project as never, deployment as never)).resolves.toEqual({
      releaseId: null, status: 'RECONCILING',
    });
    expect(controlPlane.getInstance).not.toHaveBeenCalled();
  });

  it('keeps an authorization failure queued for recovery and records a visible diagnosis', async () => {
    const { service, deployments, controlPlane, deployment, engine } = fixture();
    controlPlane.getInstance.mockRejectedValue(new BadGatewayException('Provider returned HTTP 403', { cause: 403 }));

    await expect(service.sync(deployment as never, 'owner')).resolves.toEqual(deployment);

    expect(engine.finishDeployment).not.toHaveBeenCalled();
    expect(engine.appendBuildLog).toHaveBeenCalledWith(deployment.id, [
      ['deploy', 'stderr', 'NairaCloud denied access to the workspace cluster. Deployment submission will retry.'],
    ]);
    expect(deployments.updateOne).toHaveBeenCalledWith(
      { id: deployment.id, 'submissionLease.token': expect.any(String) },
      { $unset: { submissionLease: '' } },
    );
  });

  it('backs off after a transient failure instead of retrying on every poll', async () => {
    const { service, deployments, controlPlane, deployment } = fixture();
    deployments.findOneAndUpdate
      .mockResolvedValueOnce({ id: deployment.id })
      .mockResolvedValueOnce({ submissionAttempts: 2 });
    controlPlane.getInstance.mockRejectedValue(new BadGatewayException('Provider returned HTTP 500', { cause: 500 }));

    await service.sync(deployment as never, 'owner');

    const claim = deployments.findOneAndUpdate.mock.calls[0][0];
    expect(claim.$and).toEqual([
      { $or: [{ submissionLease: null }, { 'submissionLease.expiresAt': { $lte: expect.any(Date) } }] },
      { $or: [{ nextSubmissionAt: null }, { nextSubmissionAt: { $lte: expect.any(Date) } }] },
    ]);
    expect(deployments.updateOne).toHaveBeenCalledWith(
      { id: deployment.id, providerReleaseId: null },
      { $set: { nextSubmissionAt: expect.any(Date) } },
    );
  });

  it('stops retrying and fails visibly once the attempt limit is reached', async () => {
    const { service, deployments, controlPlane, deployment, engine } = fixture();
    deployments.findOneAndUpdate
      .mockResolvedValueOnce({ id: deployment.id })
      .mockResolvedValueOnce({ submissionAttempts: MAX_SUBMISSION_ATTEMPTS });
    controlPlane.getInstance.mockRejectedValue(new BadGatewayException('Provider returned HTTP 500', { cause: 500 }));

    await service.sync(deployment as never, 'owner');

    expect(engine.finishDeployment).toHaveBeenCalledWith(deployment.id, 'DEPLOY_FAILED');
    const stopReason = `Deployment submission stopped after ${MAX_SUBMISSION_ATTEMPTS} attempts. Redeploy once the infrastructure service recovers.`;
    expect(engine.appendBuildLog).toHaveBeenCalledWith(deployment.id, [['deploy', 'stderr', stopReason]]);
    expect(deployments.updateOne).not.toHaveBeenCalledWith(
      { id: deployment.id, providerReleaseId: null },
      { $set: { nextSubmissionAt: expect.any(Date) } },
    );
  });

  it('lets a queue worker allocate a cluster for a project that has no target yet', async () => {
    const { service, project, controlPlane, deployment, allocate, engine } = fixture();
    engine.getProject.mockResolvedValue({ ...project, target: undefined });
    controlPlane.getInstance.mockResolvedValue({ status: 'CREATING' });
    engine.getInfrastructureResource.mockResolvedValue({
      id: 'resource_1', kind: 'instance', provider: 'nairacloud', legacyResourceId: 'guest_1', status: 'provisioning',
    });

    await expect(service.sync(deployment as never, 'owner')).resolves.toEqual(deployment);

    expect(allocate).toHaveBeenCalledWith('owner', 'Site');
    expect(engine.updateProject).toHaveBeenCalledWith('project_1', {
      target: { provider: 'nairacloud', resourceId: 'resource_1', label: 'Cluster' },
    });
    expect(engine.finishDeployment).not.toHaveBeenCalled();
  });

  it('moves a project off a cluster whose host node is offline', async () => {
    const { service, deployment, project, controlPlane, replaceUnhealthy, engine } = fixture();
    controlPlane.getInstance
      .mockResolvedValueOnce({ status: 'RUNNING', nodeStatus: 'OFFLINE' })
      .mockResolvedValueOnce({ status: 'CREATING', nodeStatus: 'ONLINE' });

    await expect(service.deploy('owner', project as never, deployment as never)).resolves.toEqual({
      releaseId: null, status: 'PROVISIONING',
    });

    expect(replaceUnhealthy).toHaveBeenCalledWith('owner', 'Site', 'resource_1');
    expect(engine.updateProject).toHaveBeenCalledWith('project_1', {
      target: { provider: 'nairacloud', resourceId: 'resource_2', label: 'Cluster 2' },
    });
  });

  it('replaces a cluster whose provisioning previously failed', async () => {
    const { service, deployment, project, controlPlane, replaceUnhealthy, engine } = fixture();
    controlPlane.getInstance
      .mockResolvedValueOnce({ status: 'ERROR', nodeStatus: 'ONLINE' })
      .mockResolvedValueOnce({ status: 'CREATING', nodeStatus: 'ONLINE' });

    await expect(service.deploy('owner', project as never, deployment as never)).resolves.toEqual({
      releaseId: null, status: 'PROVISIONING',
    });

    expect(replaceUnhealthy).toHaveBeenCalledWith('owner', 'Site', 'resource_1');
    expect(engine.updateProject).toHaveBeenCalledWith('project_1', {
      target: { provider: 'nairacloud', resourceId: 'resource_2', label: 'Cluster 2' },
    });
  });
});
