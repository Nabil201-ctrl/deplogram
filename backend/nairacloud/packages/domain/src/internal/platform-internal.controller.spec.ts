import { platformOrganizationIdForWorkspace } from './platform-internal.controller';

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
