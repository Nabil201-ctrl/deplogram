import { describe, expect, it } from 'vitest';

import type { DatabaseService } from '../database/database.service.js';
import type { NairaCloudControlPlaneClient } from '../infrastructure/nairacloud-control-plane.client.js';
import { PlansService } from '../plans/plans.service.js';
import { UsageService } from './usage.service.js';

describe('UsageService plan limits', () => {
  const plans = new PlansService();

  it.each(plans.listPublic())('reports the published storage and bandwidth limits for $slug', async (plan) => {
    const now = new Date();
    const start = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1);
    const project = { id: 'project_test', name: 'Test Project' };
    const traffic = [
      { at: new Date(start - 1).toISOString(), responseBytes: 900 },
      { at: new Date(start).toISOString(), responseBytes: 100 },
      { at: new Date(start).toISOString(), responseBytes: 200 },
      { at: new Date(start).toISOString() },
      { at: new Date(start).toISOString(), responseBytes: -1 },
    ].map((point) => ({ projectId: project.id, status: 200, ...point }));
    const db = {
      currentWorkspace: async () => ({ id: 'ws_test', plan: plan.slug }),
      listProjects: async () => [project],
      allDeployments: async () => [],
      listInfrastructureResources: async () => [],
      requestsOfProject: async () => traffic,
      getStorageUsage: async () => 17,
    } as unknown as DatabaseService;
    const controlPlane = {
      getArtifactStorage: async () => ({ bytes: 13 }),
      getWorkspaceEgress: async () => ({
        periodStart: new Date(start).toISOString(),
        bytes: 450,
        measuredInstances: 1,
        complete: true,
      }),
      getWorkspaceUsageSeries: async () => ({ points: [] }),
    } as unknown as NairaCloudControlPlaneClient;
    const usage = await new UsageService(db, controlPlane, plans).current('user_test');

    expect(usage.limits).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: 'bandwidth',
        used: 450,
        limit: plan.bandwidthGb * 1000 ** 3,
        unit: 'bytes',
      }),
      expect.objectContaining({
        id: 'build_artifact_storage',
        used: 13,
        limit: plan.buildArtifactStorageGb * 1024 ** 3,
        unit: 'bytes',
      }),
      expect.objectContaining({
        id: 'object_storage',
        used: 17,
        limit: plan.objectStorageGb * 1024 ** 3,
        unit: 'bytes',
      }),
    ]));
    expect(usage.bandwidthByProject).toEqual([{ projectId: project.id, name: project.name, bytes: 300 }]);
    expect(usage.bandwidthSource).toBe('workspace-egress');
    expect(usage.storageByKind).toEqual([
      { kind: 'Object storage', bytes: 17 },
      { kind: 'Build artifacts', bytes: 13 },
    ]);
  });

  it('keeps object storage visible when the provider artifact meter is unavailable', async () => {
    const db = {
      currentWorkspace: async () => ({ id: 'ws_test', plan: 'free' }),
      listProjects: async () => [],
      allDeployments: async () => [],
      listInfrastructureResources: async () => [],
      getStorageUsage: async () => 17,
    } as unknown as DatabaseService;
    const controlPlane = {
      getArtifactStorage: async () => { throw new Error('Provider unavailable'); },
      getWorkspaceEgress: async () => { throw new Error('Provider unavailable'); },
      getWorkspaceUsageSeries: async () => ({ points: [] }),
    } as unknown as NairaCloudControlPlaneClient;

    const usage = await new UsageService(db, controlPlane, plans).current('user_test');

    expect(usage.limits.find((limit) => limit.id === 'build_artifact_storage')).toBeUndefined();
    expect(usage.limits.find((limit) => limit.id === 'object_storage')?.used).toBe(17);
    expect(usage.storageByKind).toEqual([{ kind: 'Object storage', bytes: 17 }]);
    expect(usage.bandwidthSource).toBe('runtime-proxy');
  });
});
