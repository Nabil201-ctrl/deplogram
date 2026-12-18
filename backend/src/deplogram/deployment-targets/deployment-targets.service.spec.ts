import { describe, expect, it, vi } from 'vitest';

import { DeploymentTargetsService } from './deployment-targets.service.js';
import type { NairaCloudControlPlaneClient } from '../infrastructure/nairacloud-control-plane.client.js';

function serviceWithStatus(status: {
  configured: boolean;
  reachable: boolean;
  message: string;
  provisioningEnabled: boolean;
}) {
  const client = { status: vi.fn().mockResolvedValue(status) } as unknown as NairaCloudControlPlaneClient;
  return new DeploymentTargetsService(client);
}

describe('DeploymentTargetsService', () => {
  it('keeps both providers disabled when NairaCloud credentials are not configured', async () => {
    const result = await serviceWithStatus({
      configured: false,
      reachable: false,
      message: 'NairaCloud partner credentials are not configured.',
      provisioningEnabled: false,
    }).providers();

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

  it('enables deployment to existing instances when the partner API authenticates', async () => {
    const result = await serviceWithStatus({
      configured: true,
      reachable: true,
      message: 'NairaCloud partner API is reachable.',
      provisioningEnabled: false,
    }).providers();

    expect(result.providers[1]).toMatchObject({
      provider: 'nairacloud',
      state: 'ready',
      enabled: true,
      capabilities: { deploy: true, provision: false },
    });
  });

  it('enables provisioning when the partner API reports provisioning enabled', async () => {
    const result = await serviceWithStatus({
      configured: true,
      reachable: true,
      message: 'NairaCloud partner API is reachable.',
      provisioningEnabled: true,
    }).providers();

    expect(result.providers[1]).toMatchObject({
      provider: 'nairacloud',
      state: 'ready',
      enabled: true,
      capabilities: { deploy: true, provision: true },
    });
  });

  it('does not enable deployment when the configured partner API is unreachable', async () => {
    const result = await serviceWithStatus({
      configured: true,
      reachable: false,
      message: 'The NairaCloud partner API did not authenticate.',
      provisioningEnabled: false,
    }).providers();

    expect(result.providers[1]).toMatchObject({
      provider: 'nairacloud',
      state: 'unreachable',
      enabled: false,
      capabilities: { deploy: false, provision: false },
    });
  });
});
