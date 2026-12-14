import { deploymentPageFilter, deploymentPageSort } from './deployment-query.js';

describe('deployment pagination', () => {
  it('never lets a project filter cross workspace boundaries', () => {
    expect(deploymentPageFilter(['mine'], { project: ['mine', 'other'], page: 1, pageSize: 20 })).toEqual({ projectId: { $in: ['mine'] } });
    expect(deploymentPageFilter(['mine'], { project: ['other'], page: 1, pageSize: 20 })).toEqual({ projectId: { $in: [] } });
  });
  it('escapes regex metacharacters and combines filters', () => {
    const filter = deploymentPageFilter(['mine'], { q: 'a.*(b)', states: [], branch: ['main'], trigger: ['git'], page: 1, pageSize: 20 });
    expect(filter).toMatchObject({ state: { $in: [] }, 'commit.branch': { $in: ['main'] }, trigger: { $in: ['git'] }, $or: [{ projectName: { $regex: 'a\\.\\*\\(b\\)', $options: 'i' } }, expect.anything(), expect.anything()] });
  });
  it('sorts newest first by default and uses stable tie breakers', () => {
    expect(deploymentPageSort()).toEqual({ createdAt: -1, id: -1 });
    expect(deploymentPageSort('created')).toEqual({ createdAt: 1, id: 1 });
    expect(deploymentPageSort('-duration')).toEqual({ durationSeconds: -1, id: -1 });
  });
});
