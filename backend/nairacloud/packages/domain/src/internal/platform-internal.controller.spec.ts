import { PlatformInternalController, platformOrganizationIdForWorkspace } from './platform-internal.controller';

describe('platformOrganizationIdForWorkspace', () => {
  it('derives a stable NairaCloud organization id from a Deplogram workspace id', () => {
    const first = platformOrganizationIdForWorkspace('workspace-alpha');

    expect(first).toMatch(/^dplg_[a-f0-9]{40}$/);
    expect(platformOrganizationIdForWorkspace('workspace-alpha')).toBe(first);
  });

  it('keeps different workspaces in different NairaCloud organizations', () => {
    expect(platformOrganizationIdForWorkspace('workspace-alpha')).not.toBe(
      platformOrganizationIdForWorkspace('workspace-beta'),
    );
  });
});

describe('PlatformInternalController health', () => {
  it('returns a health response behind the platform HMAC guard', () => {
    const config = { get: jest.fn().mockReturnValue(false) };
    const controller = new PlatformInternalController(config as any, {} as any, {} as any);
    const result = controller.health();

    expect(result.ok).toBe(true);
    expect(result.service).toBe('nairacloud-platform-control-plane');
    expect(result.provisioningEnabled).toBe(false);
    expect(Number.isNaN(Date.parse(result.checkedAt))).toBe(false);
  });
});
