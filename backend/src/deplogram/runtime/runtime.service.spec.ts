import { afterEach, describe, expect, it, vi } from 'vitest';

import { RuntimeService } from './runtime.service.js';

describe('RuntimeService request metrics', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('returns the upstream response if recording fails and attempts to record it only once', async () => {
    const deployment = { id: 'release_1', projectId: 'proj_1', state: 'RUNNING' };
    const db = {
      getProject: vi.fn().mockResolvedValue({ liveDeploymentId: deployment.id, url: 'https://app.example' }),
      getDeployment: vi.fn().mockResolvedValue(deployment),
      appendRequest: vi.fn().mockRejectedValue(new Error('database unavailable')),
    };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('created', { status: 201 })));
    const runtime = new RuntimeService(db as never);

    const result = await runtime.proxyRequest('proj_1', {
      method: 'GET', path: '/resource?token=private', headers: {},
    });

    expect(result).toMatchObject({ status: 201, body: Buffer.from('created') });
    expect(db.appendRequest).toHaveBeenCalledExactlyOnceWith(
      deployment, false, 'unknown', 201, expect.any(Number), '/resource', 7,
    );
  });

  it('preserves binary responses and records their exact byte count', async () => {
    const deployment = { id: 'release_1', projectId: 'proj_1', state: 'RUNNING' };
    const db = {
      getProject: vi.fn().mockResolvedValue({ liveDeploymentId: deployment.id, url: 'https://app.example' }),
      getDeployment: vi.fn().mockResolvedValue(deployment),
      appendRequest: vi.fn().mockResolvedValue(undefined),
    };
    const bytes = new Uint8Array([0x00, 0x80, 0xff]);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(bytes)));

    const result = await new RuntimeService(db as never).proxyRequest('proj_1', {
      method: 'GET', path: '/image', headers: {},
    });

    expect(result.body).toEqual(Buffer.from(bytes));
    expect(db.appendRequest).toHaveBeenCalledExactlyOnceWith(
      deployment, false, 'unknown', 200, expect.any(Number), '/image', 3,
    );
  });
});
