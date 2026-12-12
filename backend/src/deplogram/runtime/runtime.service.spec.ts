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

    expect(result).toMatchObject({ status: 201, body: 'created' });
    expect(db.appendRequest).toHaveBeenCalledExactlyOnceWith(
      deployment, false, 'unknown', 201, expect.any(Number), '/resource', 7,
    );
  });
});
