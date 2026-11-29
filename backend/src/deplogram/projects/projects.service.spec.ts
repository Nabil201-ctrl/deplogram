import { NotFoundException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';

import { ProjectsService } from './projects.service.js';

describe('ProjectsService workspace access', () => {
  it('returns a project owned by the current workspace', async () => {
    const project = { id: 'project_1', workspaceId: 'workspace_a' };
    const db = {
      getProject: vi.fn().mockResolvedValue(project),
      currentWorkspace: vi.fn().mockResolvedValue({ id: 'workspace_a' }),
    };
    const service = new ProjectsService(db as never);

    await expect(service.getProject('project_1', 'user_a')).resolves.toBe(project);
  });

  it('hides projects owned by another workspace', async () => {
    const db = {
      getProject: vi.fn().mockResolvedValue({ id: 'project_1', workspaceId: 'workspace_b' }),
      currentWorkspace: vi.fn().mockResolvedValue({ id: 'workspace_a' }),
    };
    const service = new ProjectsService(db as never);

    await expect(service.getProject('project_1', 'user_a')).resolves.toBeUndefined();
  });

  it('does not mutate a project owned by another workspace', async () => {
    const db = {
      getProject: vi.fn().mockResolvedValue({ id: 'project_1', workspaceId: 'workspace_b' }),
      currentWorkspace: vi.fn().mockResolvedValue({ id: 'workspace_a' }),
      updateProject: vi.fn(),
    };
    const service = new ProjectsService(db as never);

    await expect(service.updateProject('project_1', 'user_a', { name: 'hijacked' }))
      .rejects.toBeInstanceOf(NotFoundException);
    expect(db.updateProject).not.toHaveBeenCalled();
  });

  it('fails closed when a legacy project has no workspace owner', async () => {
    const db = {
      getProject: vi.fn().mockResolvedValue({ id: 'project_1' }),
      currentWorkspace: vi.fn().mockResolvedValue({ id: 'workspace_a' }),
    };
    const service = new ProjectsService(db as never);

    await expect(service.getProject('project_1', 'user_a')).resolves.toBeUndefined();
  });
});
