import { describe, expect, it } from 'vitest';
import { signNairaCloudRequest } from './nairacloud-control-plane.client.js';

describe('NairaCloudControlPlaneClient request signing', () => {
  const request = {
    serviceId: 'deplogram-platform',
    secret: 'test-only-secret',
    timestamp: '1795939200000',
    nonce: 'nonce-1',
    method: 'POST',
    pathAndQuery: '/internal/v1/workspaces/ws_123/instances?limit=10',
    body: JSON.stringify({ image: 'ubuntu-24.04', planId: 'plan-1' }),
  };

  it('produces a SHA-256 HMAC signature', () => {
    const signature = signNairaCloudRequest(request);
    expect(signature).toMatch(/^[a-f0-9]{64}$/);
  });

  it('binds the signature to the method, path, nonce and body', () => {
    const signature = signNairaCloudRequest(request);
    expect(signNairaCloudRequest({ ...request, method: 'GET' })).not.toBe(signature);
    expect(signNairaCloudRequest({ ...request, pathAndQuery: '/internal/v1/other' })).not.toBe(signature);
    expect(signNairaCloudRequest({ ...request, nonce: 'nonce-2' })).not.toBe(signature);
    expect(signNairaCloudRequest({ ...request, body: '{}' })).not.toBe(signature);
  });
});
