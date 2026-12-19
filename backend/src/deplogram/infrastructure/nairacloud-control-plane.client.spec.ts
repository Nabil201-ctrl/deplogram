import { createHash, createHmac } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ServiceUnavailableException } from '@nestjs/common';
import { NairaCloudControlPlaneClient } from './nairacloud-control-plane.client.js';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function configureInternalApi() {
  vi.stubEnv('NAIRACLOUD_API_URL', 'https://infra.nairacloud.test');
  vi.stubEnv('DEPLOGRAM_SERVICE_ID', 'deplogram-platform');
  vi.stubEnv('DEPLOGRAM_SERVICE_SECRET', 'integration-test-secret');
}

describe('NairaCloudControlPlaneClient private HMAC API', () => {
  it('does not default to the public NairaCloud customer API', async () => {
    vi.stubEnv('NAIRACLOUD_API_URL', '');
    vi.stubEnv('NAIRACLOUD_CONTROL_PLANE_URL', '');
    vi.stubEnv('DEPLOGRAM_SERVICE_ID', 'deplogram-platform');
    vi.stubEnv('DEPLOGRAM_SERVICE_SECRET', 'integration-test-secret');
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const client = new NairaCloudControlPlaneClient();
    expect(client.isInternalConfigured()).toBe(false);
    await expect(client.getInstance('instance_1', 'workspace_1')).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects plaintext HTTP control-plane URLs outside loopback', async () => {
    vi.stubEnv('NAIRACLOUD_API_URL', 'http://api.nairacloud.xyz');
    vi.stubEnv('DEPLOGRAM_SERVICE_ID', 'deplogram-platform');
    vi.stubEnv('DEPLOGRAM_SERVICE_SECRET', 'integration-test-secret');
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const client = new NairaCloudControlPlaneClient();
    expect(client.isInternalConfigured()).toBe(false);
    await expect(client.getInstance('instance_1', 'workspace_1')).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('signs the exact release request path and body with the service HMAC identity', async () => {
    configureInternalApi();
    const release = { id: 'release_1', deploymentId: 'dep_1', status: 'PENDING' };
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ success: true, data: release }), { status: 201 }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const client = new NairaCloudControlPlaneClient();
    const input = {
      deploymentId: 'dep_1',
      instanceId: 'instance_1',
      projectId: 'project_1',
      artifactBase64: 'ZmlsZQ==',
      sha256: 'a'.repeat(64),
      buildCommand: 'npm run build',
      rootDirectory: '',
      stripTopLevel: true,
      env: {},
      startCommand: 'npm start',
      port: 3000,
    };
    await expect(client.submitRelease(input, 'workspace-alpha')).resolves.toMatchObject({
      id: 'release_1',
      status: 'PENDING',
    });

    const [url, init] = fetchMock.mock.calls[0] as [URL, RequestInit];
    const path = new URL(String(url)).pathname;
    const headers = new Headers(init.headers);
    const timestamp = headers.get('x-nairacloud-timestamp')!;
    const nonce = headers.get('x-nairacloud-nonce')!;
    expect(typeof init.body).toBe('string');
    const body = init.body as string;
    const bodyHash = createHash('sha256').update(body).digest('hex');
    const canonical = ['deplogram-platform', timestamp, nonce, 'POST', path, bodyHash].join('\n');
    const expected = createHmac('sha256', 'integration-test-secret').update(canonical).digest('hex');

    const owner = createHash('sha256').update('workspace-alpha').digest('hex').slice(0, 40);
    expect(path).toBe(`/internal/v1/platform/workspaces/workspace-alpha/organizations/dplg_${owner}/releases`);
    expect(headers.get('x-nairacloud-signature')).toBe(expected);
    expect(headers.get('authorization')).toBeNull();
    expect(JSON.parse(body)).toMatchObject({ deploymentId: 'dep_1', projectId: 'project_1' });
  });

  it('signs the query that excludes build logs from a status read', async () => {
    configureInternalApi();
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ id: 'release_1' })));
    vi.stubGlobal('fetch', fetchMock);

    await new NairaCloudControlPlaneClient().getRelease('release_1', 'workspace-alpha', { includeLogs: false });

    const [url, init] = fetchMock.mock.calls[0] as [URL, RequestInit];
    expect(url.search).toBe('?includeLogs=false');
    const headers = new Headers(init.headers);
    const canonical = [
      'deplogram-platform', headers.get('x-nairacloud-timestamp'), headers.get('x-nairacloud-nonce'),
      'GET', url.pathname + url.search, createHash('sha256').update('').digest('hex'),
    ].join('\n');
    expect(headers.get('x-nairacloud-signature')).toBe(
      createHmac('sha256', 'integration-test-secret').update(canonical).digest('hex'),
    );
  });

  it('signs the query that requests release log output after a cursor', async () => {
    configureInternalApi();
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ id: 'release_1', logs: [] })));
    vi.stubGlobal('fetch', fetchMock);

    await new NairaCloudControlPlaneClient().getRelease('release_1', 'workspace-alpha', { includeLogs: true, afterLogs: 12 });

    const [url] = fetchMock.mock.calls[0] as [URL];
    expect(url.search).toBe('?includeLogs=true&afterLogs=12');
  });

  it('provisions instances through the workspace-scoped internal API without a partner token', async () => {
    configureInternalApi();
    const instance = { id: 'instance_1', status: 'PROVISIONING' };
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ success: true, data: { instance, credentials: { username: 'root', password: 'one-time' } } }), { status: 201 }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const client = new NairaCloudControlPlaneClient();
    await expect(client.createInstance({
      planId: 'plan_free',
      image: 'ubuntu-24.04',
      imageType: 'os',
      rootPassword: 'Strong-test-password-1!',
    }, 'workspace-alpha')).resolves.toMatchObject({ instance: { id: 'instance_1' } });

    const [url, init] = fetchMock.mock.calls[0] as [URL, RequestInit];
    expect(String(url)).toMatch(/\/internal\/v1\/platform\/workspaces\/workspace-alpha\/organizations\/dplg_[a-f0-9]{40}\/instances$/);
    expect(new Headers(init.headers).get('authorization')).toBeNull();
    expect(new Headers(init.headers).get('x-nairacloud-signature')).toMatch(/^[a-f0-9]{64}$/);
  });

  it('reconciles infrastructure usage through the workspace-scoped internal API', async () => {
    configureInternalApi();
    const snapshot = {
      workspaceId: 'workspace-alpha',
      billingPrincipalId: 'deplogram-platform',
      totals: { instances: 2, running: 1, samples: 20, estimatedMonthlyNgn: 5000 },
      items: [],
    };
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ success: true, data: snapshot }), { status: 200 }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const client = new NairaCloudControlPlaneClient();
    await expect(client.reconcileWorkspaceUsage('workspace-alpha')).resolves.toMatchObject({
      workspaceId: 'workspace-alpha',
      billingPrincipalId: 'deplogram-platform',
      totals: { instances: 2, estimatedMonthlyNgn: 5000 },
    });

    const [url, init] = fetchMock.mock.calls[0] as [URL, RequestInit];
    expect(String(url)).toMatch(/\/internal\/v1\/platform\/workspaces\/workspace-alpha\/organizations\/dplg_[a-f0-9]{40}\/telemetry\/usage$/);
    expect(init.method).toBe('GET');
    expect(new Headers(init.headers).get('authorization')).toBeNull();
  });

  it('reconciles infrastructure usage through the workspace-scoped internal endpoint', async () => {
    configureInternalApi();
    const snapshot = {
      period: { start: '2026-12-01T00:00:00.000Z', asOf: '2026-12-01T12:00:00.000Z' },
      totals: { instances: 2, running: 1, samples: 10, estimatedMonthlyNgn: 5000 },
      items: [],
    };
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ success: true, data: snapshot }), { status: 200 }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const client = new NairaCloudControlPlaneClient();
    await expect(client.reconcileWorkspaceUsage('workspace-alpha')).resolves.toEqual(snapshot);

    const [url, init] = fetchMock.mock.calls[0] as [URL, RequestInit];
    expect(String(url)).toMatch(/\/internal\/v1\/platform\/workspaces\/workspace-alpha\/organizations\/dplg_[a-f0-9]{40}\/telemetry\/usage$/);
    expect(init.method).toBe('GET');
    expect(new Headers(init.headers).get('authorization')).toBeNull();
  });

  it('signs telemetry series requests with milliseconds and the query string', async () => {
    configureInternalApi();
    const series = {
      range: '24h',
      granularity: 'hour',
      points: [],
    };
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ success: true, data: series }), { status: 200 }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const client = new NairaCloudControlPlaneClient();
    await expect(client.getWorkspaceUsageSeries('workspace-alpha', '24h')).resolves.toEqual(series);

    const [url, init] = fetchMock.mock.calls[0] as [URL, RequestInit];
    const target = new URL(String(url));
    const headers = new Headers(init.headers);
    const timestamp = headers.get('x-nairacloud-timestamp')!;
    const nonce = headers.get('x-nairacloud-nonce')!;
    const bodyHash = createHash('sha256').update('').digest('hex');
    const canonical = [
      'deplogram-platform',
      timestamp,
      nonce,
      'GET',
      `${target.pathname}${target.search}`,
      bodyHash,
    ].join('\n');
    const expected = createHmac('sha256', 'integration-test-secret').update(canonical).digest('hex');

    expect(timestamp).toMatch(/^\d{13}$/);
    expect(target.search).toBe('?range=24h');
    expect(headers.get('x-nairacloud-signature')).toBe(expected);
  });

  it('filters exec logs locally when a gateway rejects the signed cursor query', async () => {
    configureInternalApi();
    const lines = [
      { n: 1, at: '2026-12-12T12:00:00Z', level: 'info', source: 'app', text: 'first' },
      { n: 2, at: '2026-12-12T12:00:01Z', level: 'info', source: 'app', text: 'second' },
    ];
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response('', { status: 401 }))
      .mockImplementation(async () => new Response(JSON.stringify({ lines, done: true, exitCode: 0 })));
    vi.stubGlobal('fetch', fetchMock);

    const client = new NairaCloudControlPlaneClient();
    await expect(client.execInstanceLogs('session_1', 1, 'workspace-alpha')).resolves.toMatchObject({ lines: [lines[1]] });
    await expect(client.execInstanceLogs('session_1', 2, 'workspace-alpha')).resolves.toMatchObject({ lines: [] });
    expect(fetchMock.mock.calls.map(([url]) => (url as URL).search)).toEqual(['?after=1', '', '']);
  });

  it('fails closed when the service secret is missing', async () => {
    vi.stubEnv('NAIRACLOUD_API_URL', 'https://infra.nairacloud.test');
    vi.stubEnv('DEPLOGRAM_SERVICE_ID', 'deplogram-platform');
    vi.stubEnv('DEPLOGRAM_SERVICE_SECRET', '');
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const client = new NairaCloudControlPlaneClient();
    await expect(client.listPlans('workspace_1')).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('NairaCloudControlPlaneClient status', () => {
  it('reports compute availability from the control-plane health endpoint', async () => {
    configureInternalApi();
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({
        success: true,
        data: { ok: true, provisioningEnabled: true, computeAvailable: true, onlineNodes: 2, plans: 3, instances: 1 },
      }), { status: 200 }),
    );
    vi.stubGlobal('fetch', fetchMock);

    await expect(new NairaCloudControlPlaneClient().status()).resolves.toMatchObject({
      configured: true,
      reachable: true,
      provisioningEnabled: true,
      computeAvailable: true,
      onlineNodes: 2,
    });
    const [url, init] = fetchMock.mock.calls[0] as [URL, RequestInit];
    expect((url as URL).pathname).toBe('/internal/v1/platform/health');
    expect(init.method).toBe('GET');
  });

  it('does not treat online count alone as compute when the plane reports none', async () => {
    configureInternalApi();
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({
        success: true,
        data: { ok: true, provisioningEnabled: true, computeAvailable: false, onlineNodes: 0 },
      }), { status: 200 }),
    );
    vi.stubGlobal('fetch', fetchMock);

    await expect(new NairaCloudControlPlaneClient().status()).resolves.toMatchObject({
      reachable: true,
      computeAvailable: false,
      onlineNodes: 0,
    });
  });

  it('reports no compute availability when unconfigured', async () => {
    vi.stubEnv('NAIRACLOUD_API_URL', '');
    vi.stubEnv('NAIRACLOUD_CONTROL_PLANE_URL', '');
    const status = await new NairaCloudControlPlaneClient().status();
    expect(status).toMatchObject({
      configured: false,
      reachable: false,
      computeAvailable: false,
      onlineNodes: 0,
    });
  });
});
