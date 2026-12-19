import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AuthController } from './auth.controller.js';

function setup(computeAvailable: boolean) {
  const viewer = { id: 'user_1', name: 'Ada Lovelace', email: 'ada@example.com', image: null };
  const db = {
    signUp: vi.fn().mockResolvedValue({ viewer, sessionToken: 'session_old' }),
    addUserMessage: vi.fn().mockResolvedValue(undefined),
    endSession: vi.fn().mockResolvedValue(undefined),
    createSession: vi.fn().mockResolvedValue('session_new'),
  };
  const freeTier = { allocate: vi.fn().mockResolvedValue({ resource: { id: 'instance_1', status: 'running' } }) };
  const controlPlane = {
    status: vi.fn().mockResolvedValue({
      configured: true,
      reachable: true,
      provisioningEnabled: true,
      computeAvailable,
      onlineNodes: computeAvailable ? 1 : 0,
      checkedAt: new Date().toISOString(),
      message: 'ok',
    }),
  };
  const controller = new AuthController(
    db as never,
    freeTier as never,
    {} as never,
    controlPlane as never,
  );
  const req = { ip: '127.0.0.1', headers: { 'user-agent': 'vitest/1' } } as never;
  const res = { setHeader: vi.fn() } as never;
  return { controller, req, res, db, freeTier, controlPlane, viewer };
}

describe('AuthController signUp compute warning', () => {
  beforeEach(() => {
    vi.stubEnv('DEPLOGRAM_FREE_TIER', 'false');
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('adds the queue warning only when the control plane has no compute', async () => {
    const { controller, req, res, db, controlPlane, viewer } = setup(false);

    await expect(controller.signUp({
      name: viewer.name,
      email: viewer.email,
      password: 'Analytical-Engine-1815',
    }, req, res)).resolves.toEqual(viewer);

    expect(controlPlane.status).toHaveBeenCalledTimes(1);
    expect(db.addUserMessage).toHaveBeenCalledWith(viewer.id, {
      text: 'No compute is available yet. Your deployments will be queued until a compute node is provisioned.',
      type: 'warning',
    });
  });

  it('does not warn when the control plane has placeable compute', async () => {
    const { controller, req, res, db, controlPlane, viewer } = setup(true);

    await expect(controller.signUp({
      name: viewer.name,
      email: viewer.email,
      password: 'Analytical-Engine-1815',
    }, req, res)).resolves.toEqual(viewer);

    expect(controlPlane.status).toHaveBeenCalledTimes(1);
    expect(db.addUserMessage).not.toHaveBeenCalled();
  });
});
