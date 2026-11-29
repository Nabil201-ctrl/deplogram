import { platformInstanceScopeFilter } from './instances.service';

describe('platformInstanceScopeFilter', () => {
  const scope = {
    workspaceId: 'workspace-a',
    organizationId: 'dplg-org-a',
    partnerId: 'deplogram-partner',
  };

  it('binds every lookup to the service user, workspace, organization and partner', () => {
    expect(platformInstanceScopeFilter('platform-user', scope, 'instance-a')).toEqual({
      userId: 'platform-user',
      _id: 'instance-a',
      platformWorkspaceId: 'workspace-a',
      platformLegacyOrganizationId: 'dplg-org-a',
      partnerId: 'deplogram-partner',
    });
  });

  it('does not allow the same service principal to cross workspace boundaries', () => {
    const first = platformInstanceScopeFilter('platform-user', scope);
    const second = platformInstanceScopeFilter('platform-user', {
      ...scope,
      workspaceId: 'workspace-b',
      organizationId: 'dplg-org-b',
    });

    expect(first).not.toEqual(second);
    expect(second.platformWorkspaceId).toBe('workspace-b');
    expect(second.platformLegacyOrganizationId).toBe('dplg-org-b');
  });
});
