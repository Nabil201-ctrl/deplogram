import { NodeModel } from '@nairacloud/mongoose';
import {
  PlatformInternalController,
  platformOrganizationIdForWorkspace,
  platformPrincipalEmailForWorkspace,
  platformPrincipalUserIdForWorkspace,
} from './platform-internal.controller';

describe('platformOrganizationIdForWorkspace', () => {
  it('derives a stable NairaCloud organization id from a Deplogram workspace id', () => {
    const first = platformOrganizationIdForWorkspace('workspace-alpha');

    expect(first).toMatch(/^dplg_[a-f0-9]{40}$/);
    expect(platformOrganizationIdForWorkspace('workspace-alpha')).toBe(first);
  });

  it('keeps different workspaces in different NairaCloud organizations', () => {
    expect(platformOrganizationIdForWorkspace('workspace-alpha')).not.toBe(
      platformOrganizationIdForWorkspace('workspace-beta'),
    );
  });
});

describe('PlatformInternalController health', () => {
  afterEach(() => jest.restoreAllMocks());

  it('returns a health response behind the platform HMAC guard', async () => {
    const config = { get: jest.fn().mockReturnValue(false) };
    const nodeQuery = {
      select: jest.fn().mockReturnThis(),
      lean: jest.fn().mockResolvedValue([]),
    };
    jest.spyOn(NodeModel, 'find').mockReturnValue(nodeQuery as never);
    const controller = new PlatformInternalController(
      config as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
    );
    const result = await controller.health();

    expect(result.ok).toBe(true);
    expect(result.service).toBe('nairacloud-platform-control-plane');
    expect(result.provisioningEnabled).toBe(false);
    expect(result.computeAvailable).toBe(false);
    expect(Number.isNaN(Date.parse(result.checkedAt))).toBe(false);
  });

  it('reports compute availability from placeable nodes', async () => {
    const config = { get: jest.fn().mockReturnValue(true) };
    const nodeQuery = {
      select: jest.fn().mockReturnThis(),
      lean: jest.fn().mockResolvedValue([
        { status: 'ONLINE', lastHeartbeatAt: new Date() },
      ]),
    };
    jest.spyOn(NodeModel, 'find').mockReturnValue(nodeQuery as never);
    const controller = new PlatformInternalController(
      config as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
    );
    const result = await controller.health();

    expect(result.computeAvailable).toBe(true);
    expect(result.onlineNodes).toBe(1);
  });
});

describe('workspace platform service principals', () => {
  it('derives a stable, distinct service user id per workspace', () => {
    const first = platformPrincipalUserIdForWorkspace('workspace-alpha', 'deplogram-platform-user');
    expect(first).toMatch(/^deplogram-platform-user-[a-f0-9]{24}$/);
    expect(platformPrincipalUserIdForWorkspace('workspace-alpha', 'deplogram-platform-user')).toBe(first);
    expect(platformPrincipalUserIdForWorkspace('workspace-beta', 'deplogram-platform-user')).not.toBe(first);
  });

  it('derives a unique valid email alias per workspace', () => {
    const first = platformPrincipalEmailForWorkspace('workspace-alpha', 'platform@deplogram.internal');
    expect(first).toMatch(/^platform\+[a-f0-9]{16}@deplogram\.internal$/);
    expect(platformPrincipalEmailForWorkspace('workspace-beta', 'platform@deplogram.internal')).not.toBe(first);
  });
});


describe('workspace-scoped internal release operations', () => {
  const workspaceContext = { userId: 'workspace-principal-1', partnerId: 'deplogram-platform' };

  function controllerWithReleaseMocks() {
    const releases = {
      submit: jest.fn().mockResolvedValue({ id: 'release_1' }),
      get: jest.fn().mockResolvedValue({ id: 'release_1' }),
      getLogStreamId: jest.fn().mockResolvedValue(null),
      rollback: jest.fn().mockResolvedValue({ id: 'rollback_1' }),
      storedArtifactBytesForOwner: jest.fn().mockResolvedValue(42),
    };
    const usage = { workspaceEgress: jest.fn().mockResolvedValue({ bytes: 42, measuredInstances: 1 }) };
    const logs = { listChunks: jest.fn().mockResolvedValue({ chunks: [], lastChunkNumber: -1 }) };
    const controller = new PlatformInternalController(
      { get: jest.fn().mockReturnValue(false) } as any,
      {} as any,
      usage as any,
      releases as any,
      {} as any,
      {} as any,
      logs as any,
    );
    jest.spyOn(controller as any, 'context').mockResolvedValue(workspaceContext);
    return { controller, releases, usage, logs };
  }

  it('submits a release under the resolved workspace principal', async () => {
    const { controller, releases } = controllerWithReleaseMocks();
    const input = { deploymentId: 'dep_1', instanceId: 'instance_1', projectId: 'project_1' } as any;

    await controller.submitRelease('workspace_1', 'org_1', input);

    expect(releases.submit).toHaveBeenCalledWith(
      'deplogram-platform',
      input,
      'workspace-principal-1',
    );
  });

  it('scopes release status reads to the resolved workspace principal', async () => {
    const { controller, releases } = controllerWithReleaseMocks();

    await controller.getRelease('workspace_1', 'org_1', 'release_1');

    expect(releases.get).toHaveBeenCalledWith(
      'release_1',
      'deplogram-platform',
      'workspace-principal-1',
    );
  });

  it('returns scrubbed release command output when logs are requested', async () => {
    const { controller, releases, logs } = controllerWithReleaseMocks();
    releases.getLogStreamId = jest.fn().mockResolvedValue('stream_1');
    logs.listChunks = jest.fn().mockResolvedValue({
      chunks: [
        { chunkNumber: 0, content: '$ npm install', createdAt: '2026-12-01T10:00:00.000Z', step: 'install', stream: 'stdout' },
        { chunkNumber: 1, content: 'added 42 packages', createdAt: '2026-12-01T10:00:04.000Z', step: 'install', stream: 'stdout' },
      ],
      lastChunkNumber: 1,
    });

    const result = await controller.getRelease('workspace_1', 'org_1', 'release_1', 'true', '0');

    expect(logs.listChunks).toHaveBeenCalledWith('stream_1', 0, 1000);
    expect(result).toMatchObject({
      id: 'release_1',
      logs: [
        { n: 0, step: 'install', stream: 'stdout', text: '$ npm install' },
        { n: 1, step: 'install', stream: 'stdout', text: 'added 42 packages' },
      ],
    });
  });

  it('scopes artifact rollback to the resolved workspace principal', async () => {
    const { controller, releases } = controllerWithReleaseMocks();

    await controller.rollbackRelease('workspace_1', 'org_1', 'release_1', { deploymentId: 'dep_rollback_1' });

    expect(releases.rollback).toHaveBeenCalledWith(
      'deplogram-platform',
      'release_1',
      'dep_rollback_1',
      'workspace-principal-1',
    );
  });

  it('scopes artifact storage totals to the resolved workspace principal', async () => {
    const { controller, releases } = controllerWithReleaseMocks();

    await expect(controller.getArtifactStorage('workspace_1', 'org_1')).resolves.toEqual({ bytes: 42 });
    expect(releases.storedArtifactBytesForOwner).toHaveBeenCalledWith(
      'deplogram-platform',
      'workspace-principal-1',
    );
  });

  it('scopes network egress totals to the resolved workspace principal', async () => {
    const { controller, usage } = controllerWithReleaseMocks();

    await expect(controller.telemetryEgress('workspace_1', 'org_1')).resolves.toEqual({ bytes: 42, measuredInstances: 1 });
    expect(usage.workspaceEgress).toHaveBeenCalledWith({
      partnerId: 'deplogram-platform',
      userId: 'workspace-principal-1',
    });
  });
});

