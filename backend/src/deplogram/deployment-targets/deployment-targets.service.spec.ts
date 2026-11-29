import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DeploymentTargetsService } from './deployment-targets.service.js';

describe('DeploymentTargetsService', () => {
  const originalApiUrl = process.env.NAIRACLOUD_API_URL;
  const originalNodeEnv = process.env.NODE_ENV;

  beforeEach(() => {
    delete process.env.NAIRACLOUD_API_URL;
    process.env.NODE_ENV = 'test';
  });

  afterEach(() => {
    if (originalApiUrl === undefined) delete process.env.NAIRACLOUD_API_URL;
    else process.env.NAIRACLOUD_API_URL = originalApiUrl;

    if (originalNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = originalNodeEnv;

    vi.unstubAllGlobals();
  });

  it('reports providers as unavailable until their deployment adapters exist', async () => {
    const result = await new DeploymentTargetsService().providers();

    expect(result.providers).toHaveLength(2);
    expect(result.providers[0]).toMatchObject({
      provider: 'ssh',
      state: 'not_implemented',
      enabled: false,
      capabilities: { deploy: false, provision: false },
    });
    expect(result.providers[1]).toMatchObject({
      provider: 'nairacloud',
      state: 'unconfigured',
      enabled: false,
      capabilities: { deploy: false, provision: false },
    });
  });

  it('checks only the configured NairaCloud health endpoint', async () => {
    process.env.NAIRACLOUD_API_URL = 'https://api.nairacloud.xyz';
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const result = await new DeploymentTargetsService().providers();

    expect(fetchMock).toHaveBeenCalledOnce();
    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.nairacloud.xyz/health',
      expect.objectContaining({ method: 'GET', redirect: 'error' }),
    );
    expect(result.providers[1]).toMatchObject({
      state: 'ready',
      enabled: false,
      capabilities: { deploy: false, provision: false },
    });
  });

  it('rejects non-HTTPS remote endpoints without making a request', async () => {
    process.env.NAIRACLOUD_API_URL = 'http://api.nairacloud.xyz';
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const result = await new DeploymentTargetsService().providers();

    expect(fetchMock).not.toHaveBeenCalled();
    expect(result.providers[1].state).toBe('unconfigured');
  });

  it('does not expose upstream response details when the health check fails', async () => {
    process.env.NAIRACLOUD_API_URL = 'https://api.nairacloud.xyz';
    const fetchMock = vi.fn().mockResolvedValue(new Response('internal details', { status: 503 }));
    vi.stubGlobal('fetch', fetchMock);

    const result = await new DeploymentTargetsService().providers();

    expect(result.providers[1]).toMatchObject({
      state: 'unreachable',
      enabled: false,
      message: 'The NairaCloud control plane did not report a healthy response.',
    });
    expect(JSON.stringify(result)).not.toContain('internal details');
  });
});
