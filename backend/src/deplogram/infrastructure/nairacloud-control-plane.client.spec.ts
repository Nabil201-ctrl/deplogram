import { afterEach, describe, expect, it, vi } from 'vitest';
import { ServiceUnavailableException } from '@nestjs/common';
import { NairaCloudControlPlaneClient } from './nairacloud-control-plane.client.js';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('NairaCloudControlPlaneClient authentication', () => {

  it('does not default to the public NairaCloud customer API', async () => {
    vi.stubEnv('NAIRACLOUD_API_URL', '');
    vi.stubEnv('NAIRACLOUD_CONTROL_PLANE_URL', '');
    vi.stubEnv('NAIRACLOUD_PARTNER_TOKEN', 'nc_partner_test-secret');
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const client = new NairaCloudControlPlaneClient();
    expect(client.isConfigured()).toBe(false);
    await expect(client.request('GET', '/v1/plans')).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects plaintext HTTP control-plane URLs outside loopback', async () => {
    vi.stubEnv('NAIRACLOUD_API_URL', 'http://api.nairacloud.xyz');
    vi.stubEnv('NAIRACLOUD_PARTNER_TOKEN', 'nc_partner_test-secret');
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const client = new NairaCloudControlPlaneClient();
    expect(client.isConfigured()).toBe(false);
    await expect(client.request('GET', '/v1/plans')).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('uses the NairaCloud partner bearer token against the versioned API', async () => {
    vi.stubEnv('NAIRACLOUD_API_URL', 'https://api.nairacloud.test');
    vi.stubEnv('NAIRACLOUD_PARTNER_TOKEN', 'nc_partner_test-secret');
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ items: [] }), { status: 200 }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const client = new NairaCloudControlPlaneClient();
    await expect(client.request('GET', '/v1/instances')).resolves.toEqual({ items: [] });

    const [url, init] = fetchMock.mock.calls[0] as [URL, RequestInit];
    expect(String(url)).toBe('https://api.nairacloud.test/v1/instances');
    expect(new Headers(init.headers).get('authorization')).toBe('Bearer nc_partner_test-secret');
    expect(new Headers(init.headers).get('x-nairacloud-signature')).toBeNull();
  });

  it('forwards the authenticated Deplogram workspace as tenant context', async () => {
    vi.stubEnv('NAIRACLOUD_API_URL', 'https://api.nairacloud.test');
    vi.stubEnv('NAIRACLOUD_PARTNER_TOKEN', 'nc_partner_test-secret');
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ id: 'inst_1' }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const client = new NairaCloudControlPlaneClient();
    await client.request('GET', '/v1/instances/inst_1', undefined, 'ws_deplogram_1');

    const [, init] = fetchMock.mock.calls[0] as [URL, RequestInit];
    expect(new Headers(init.headers).get('x-nairacloud-workspace-id')).toBe('ws_deplogram_1');
  });

  it('submits an immutable release through the workspace-scoped HMAC endpoint', async () => {
    vi.stubEnv('NAIRACLOUD_API_URL', 'https://infra.nairacloud.test');
    vi.stubEnv('DEPLOGRAM_SERVICE_ID', 'deplogram-platform');
    vi.stubEnv('DEPLOGRAM_SERVICE_SECRET', 'integration-test-secret');
    const release = {
      id: 'release_1',
      deploymentId: 'dep_1',
      status: 'PENDING',
      artifactSha256: 'a'.repeat(64),
    };
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ success: true, data: release }), { status: 201 }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const client = new NairaCloudControlPlaneClient();
    await expect(client.submitRelease({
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
    }, 'workspace-alpha')).resolves.toMatchObject({ id: 'release_1', status: 'PENDING' });

    const [url, init] = fetchMock.mock.calls[0] as [URL, RequestInit];
    expect(String(url)).toMatch(/^https:\/\/infra\.nairacloud\.test\/internal\/v1\/platform\/workspaces\/workspace-alpha\/organizations\/dplg_[a-f0-9]{40}\/releases$/);
    expect(JSON.parse(String(init.body))).toMatchObject({
      deploymentId: 'dep_1',
      instanceId: 'instance_1',
      projectId: 'project_1',
      sha256: 'a'.repeat(64),
    });
    const headers = new Headers(init.headers);
    expect(headers.get('x-nairacloud-service-id')).toBe('deplogram-platform');
    expect(headers.get('x-nairacloud-signature')).toMatch(/^[a-f0-9]{64}$/);
    expect(headers.get('authorization')).toBeNull();
  });


  it('rejects missing or non-partner credentials before making a request', async () => {
    vi.stubEnv('NAIRACLOUD_API_URL', 'https://api.nairacloud.test');
    vi.stubEnv('NAIRACLOUD_PARTNER_TOKEN', 'not-a-partner-token');
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const client = new NairaCloudControlPlaneClient();
    await expect(client.request('GET', '/v1/instances')).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects paths outside the NairaCloud versioned API', async () => {
    vi.stubEnv('NAIRACLOUD_API_URL', 'https://api.nairacloud.test');
    vi.stubEnv('NAIRACLOUD_PARTNER_TOKEN', 'nc_partner_test-secret');
    const client = new NairaCloudControlPlaneClient();
    await expect(client.request('GET', '/internal/v1/platform/health')).rejects.toBeInstanceOf(ServiceUnavailableException);
  });

  it('does not follow redirects from the provider API', async () => {
    vi.stubEnv('NAIRACLOUD_API_URL', 'https://api.nairacloud.test');
    vi.stubEnv('NAIRACLOUD_PARTNER_TOKEN', 'nc_partner_test-secret');
    const fetchMock = vi.fn().mockRejectedValue(new Error('redirect blocked'));
    vi.stubGlobal('fetch', fetchMock);

    const client = new NairaCloudControlPlaneClient();
    await expect(client.request('GET', '/v1/instances')).rejects.toThrow('Unable to reach the NairaCloud API.');
    expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({ redirect: 'error' });
  });
});
