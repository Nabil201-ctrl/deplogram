import type { Request, Response } from 'express';
import { GitController } from './git.controller.js';
import { DeploymentService } from '../deployments/deployments.service.js';
import { ProjectsService } from '../projects/projects.service.js';
import { FreeTierAllocationService } from '../infrastructure/free-tier-allocation.service.js';
import { NairaCloudDeploymentService } from '../infrastructure/nairacloud-deployment.service.js';

const viewer = { id: 'user_1', email: 'dev@example.test', name: 'Dev', image: null };
const request = { user: viewer, cookies: {} } as unknown as Request;
const sha = 'a'.repeat(40);
const project = { id: 'proj_1', name: 'web', repository: 'repo_10', branch: 'main', runtime: 'static' };
const deployment = { id: 'dep_1', projectId: project.id, state: 'QUEUED', config: {}, commit: { sha, branch: 'main' } };

describe('GitHub hosting flow', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('uses the configured GitHub callback and requires matching state and session', async () => {
    vi.stubEnv('GITHUB_CLIENT_ID', 'test-client');
    vi.stubEnv('GITHUB_CLIENT_SECRET', 'test-secret');
    vi.stubEnv('GITHUB_CALLBACK_URL', 'https://api.example.test/v1/git/callback');
    const store = { githubAuthCallback: vi.fn().mockResolvedValue({ userId: viewer.id, account: 'dev' }) };
    const controller = new GitController(store as never, {} as never);
    const res = { cookie: vi.fn(), clearCookie: vi.fn(), redirect: vi.fn() };
    const authorization = new URL((await controller.connect(request, res as unknown as Response)).url);
    expect(authorization.searchParams.get('redirect_uri')).toBe('https://api.example.test/v1/git/callback');
    const state = authorization.searchParams.get('state')!;
    expect(state).not.toContain(viewer.id);
    expect(res.cookie).toHaveBeenCalledWith('deplogram_git_state', `${viewer.id}.${state}`, expect.objectContaining({ httpOnly: true }));

    const cookie = { deplogram_git_state: `${viewer.id}.${state}` };
    await controller.callback({ ...request, cookies: cookie } as Request, 'code', 'different-state', res as unknown as Response);
    expect(store.githubAuthCallback).not.toHaveBeenCalled();
    await controller.callback({ ...request, cookies: cookie } as Request, 'code', state, res as unknown as Response);
    expect(store.githubAuthCallback).toHaveBeenCalledWith('code', viewer.id);
    expect(res.redirect).toHaveBeenLastCalledWith(expect.stringContaining('connected=1'));
  });

  it('never sends the internal OAuth credential to the dashboard', async () => {
    const controller = new GitController({
      getConnection: vi.fn().mockResolvedValue({ provider: 'github', connected: true, account: 'dev', accessToken: 'internal-token' }),
    } as never, {} as never);
    expect(await controller.connection(request)).toEqual({ provider: 'github', connected: true, account: 'dev', lastSyncedAt: undefined });
  });

  it('pins the first deployment to the selected GitHub commit and starts reconciliation', async () => {
    const db = {
      getRepositories: vi.fn().mockResolvedValue([{ id: 'repo_10' }]),
      getBranches: vi.fn().mockResolvedValue([{ name: 'main', commit: { sha, message: 'First release' } }]),
      createProject: vi.fn().mockResolvedValue(project),
      createDeployment: vi.fn().mockResolvedValue(deployment),
      getProject: vi.fn().mockResolvedValue(project),
      deploymentsOfProject: vi.fn().mockResolvedValue([{ ...deployment, createdAt: new Date().toISOString() }]),
    };
    const hosting = { sync: vi.fn().mockResolvedValue({ ...deployment, state: 'DEPLOYING' }) };
    const service = new ProjectsService(db as never, hosting as never, {} as never);
    const result = await service.createProject(viewer.id, {
      name: 'web', repositoryId: 'repo_10', branch: 'main', runtime: 'static',
      config: { rootDirectory: null, startCommand: null, buildCommand: null, port: null }, env: [],
    });
    expect(db.getBranches).toHaveBeenCalledWith('repo_10', viewer.id);
    expect(db.createDeployment).toHaveBeenCalledWith('proj_1', expect.objectContaining({ commitSha: sha, commitMessage: 'First release' }));
    expect(hosting.sync).toHaveBeenCalledWith(deployment, viewer.id);
    expect(result.deployment.state).toBe('DEPLOYING');
  });

  it('recovers the workspace cluster after a provider response was lost', async () => {
    const leases = { updateOne: vi.fn().mockResolvedValue({}), deleteOne: vi.fn().mockResolvedValue({}) };
    const db = {
      currentWorkspace: vi.fn().mockResolvedValue({ id: 'workspace_1' }),
      createInfrastructureResource: vi.fn(async (resource) => ({ id: 'infra_1', ...resource })),
    };
    const database = {
      engine: db,
      listInfrastructureResources: vi.fn().mockResolvedValue([]),
      listProjects: vi.fn().mockResolvedValue([]),
      getCollection: () => leases,
    };
    const createInstance = vi.fn<(input: { hostname: string }) => Promise<never>>().mockRejectedValue(new Error('Provider request timed out'));
    const controlPlane = {
      isInternalConfigured: () => true,
      listPlans: vi.fn().mockResolvedValue([{ id: 'free', cpu: 1, ramMb: 512, priceNgn: 0 }]),
      listWorkspaceInstances: vi.fn().mockResolvedValue([]),
      createInstance,
    };
    const service = new FreeTierAllocationService(database as never, controlPlane as never);
    await expect(service.allocate(viewer.id, 'web')).rejects.toThrow('timed out');
    const { hostname } = createInstance.mock.calls[0][0];
    controlPlane.listWorkspaceInstances.mockResolvedValue([{ id: 'node_1', hostname, status: 'CREATING' }]);
    const result = await service.allocate(viewer.id, 'web');
    expect(result.resource).toMatchObject({ legacyResourceId: 'node_1', status: 'provisioning' });
    expect(createInstance).toHaveBeenCalledTimes(1);
    expect(leases.deleteOne).toHaveBeenCalledTimes(2);
  });

  it('resumes pending provisioning on behalf of the deployment workspace', async () => {
    const claim = vi.fn().mockResolvedValueOnce({ id: deployment.id }).mockResolvedValue(null);
    const reschedule = vi.fn().mockResolvedValue({ matchedCount: 1 });
    const db = {
      getCollection: () => ({ findOneAndUpdate: claim, updateOne: reschedule }),
      getDeployment: vi.fn().mockResolvedValue(deployment),
      getProject: vi.fn().mockResolvedValue({ ...project, workspaceId: 'workspace_1' }),
      getWorkspace: vi.fn().mockResolvedValue({ ownerId: viewer.id }),
    };
    const hosting = { sync: vi.fn().mockResolvedValue(deployment) };
    const service = new DeploymentService(db as never, hosting as never);
    await expect(service.reconcileNext()).resolves.toEqual({ deploymentId: deployment.id });
    await expect(service.reconcileNext()).resolves.toEqual({ deploymentId: null });
    expect(hosting.sync).toHaveBeenCalledExactlyOnceWith(deployment, viewer.id);
    const lease = claim.mock.calls[0] as unknown as [unknown, { $set: { reconcileAfter: Date } }];
    expect(reschedule).toHaveBeenCalledExactlyOnceWith(
      { id: deployment.id, reconcileAfter: lease[1].$set.reconcileAfter },
      { $set: { reconcileAfter: expect.any(Date) } },
    );
    const [filter, update] = reschedule.mock.calls[0] as unknown as [{ reconcileAfter: Date }, { $set: { reconcileAfter: Date } }];
    expect(filter.reconcileAfter.getTime() - update.$set.reconcileAfter.getTime()).toBeGreaterThan(20_000);
  });

  it('publishes the live release using its own provider route and node addresses', async () => {
    const db = {
      currentWorkspace: vi.fn().mockResolvedValue({ id: 'workspace_1' }),
      setDeploymentUrl: vi.fn(),
      setProjectUrl: vi.fn(),
      finishDeployment: vi.fn(),
      markLive: vi.fn(),
      getDeployment: vi.fn().mockResolvedValue({ ...deployment, state: 'RUNNING', live: true }),
    };
    const controlPlane = {
      getRelease: vi.fn().mockResolvedValue({
        status: 'ACTIVE', isActive: true, instanceId: 'node_1', routeLabel: 'web-a12',
        url: 'https://web-a12-cluster.nairacloud.xyz',
      }),
      getInstance: vi.fn().mockResolvedValue({ hostname: 'cluster', nodeIpv6: '2001:db8::1' }),
    };
    const dns = { enabled: true, syncInstance: vi.fn() };
    const hosting = new NairaCloudDeploymentService({ engine: db } as never, controlPlane as never, dns as never, {} as never, {} as never);
    await expect(hosting.sync({ ...deployment, providerReleaseId: 'release_1' } as never, viewer.id)).resolves.toHaveProperty('live', true);
    expect(db.setProjectUrl).toHaveBeenCalledWith(project.id, 'https://web-a12-cluster.nairacloud.xyz');
    expect(dns.syncInstance).toHaveBeenCalledWith({ id: deployment.id, hostname: 'cluster' }, [{ label: 'web-a12' }], undefined, '2001:db8::1');
  });

  it('submits a plain static site from the project root without requiring a build output directory', async () => {
    const db = {
      currentWorkspace: vi.fn().mockResolvedValue({ id: 'workspace_1' }),
      getInfrastructureResource: vi.fn().mockResolvedValue({
        kind: 'instance', provider: 'nairacloud', workspaceId: 'workspace_1', legacyResourceId: 'node_1', status: 'running',
      }),
      getRepositories: vi.fn().mockResolvedValue([{ id: 'repo_10' }]),
      getRepositoryArchive: vi.fn().mockResolvedValue(Buffer.from('source archive')),
      setDeploymentProviderReleaseId: vi.fn(),
      finishDeployment: vi.fn(),
    };
    const execution = { submitRelease: vi.fn().mockResolvedValue({ id: 'release_1', status: 'PENDING' }) };
    const leases = { findOneAndUpdate: vi.fn().mockResolvedValue({ id: deployment.id }), updateOne: vi.fn().mockResolvedValue({ modifiedCount: 1 }) };
    const hosting = new NairaCloudDeploymentService({ engine: db, getCollection: () => leases } as never, {
      isInternalConfigured: () => true, getInstance: vi.fn().mockResolvedValue({ status: 'RUNNING' }),
    } as never, {} as never, execution as never, {
      allocate: vi.fn(),
      runtimeWarmupPending: vi.fn().mockReturnValue(false),
    } as never);
    await hosting.deploy(viewer.id, { ...project, target: { provider: 'nairacloud', resourceId: 'infra_1' } } as never, deployment as never);
    expect(db.getRepositoryArchive).toHaveBeenCalledWith(viewer.id, 'repo_10', sha);
    expect(execution.submitRelease).toHaveBeenCalledWith(expect.objectContaining({
      instanceId: 'node_1', startCommand: 'python3 -m http.server "$PORT" --directory \'.\'', outputDirectory: undefined,
    }), 'workspace_1');
  });
});
