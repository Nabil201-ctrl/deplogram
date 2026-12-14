import type { DeploymentState } from '../types.js';

export interface DeploymentPageOptions {
  q?: string;
  states?: readonly DeploymentState[];
  project?: string[];
  branch?: string[];
  trigger?: string[];
  sort?: string;
  page: number;
  pageSize: number;
}

/** The project IDs are obtained from the authenticated workspace, never from
 * the request. Intersect filters instead of allowing a caller to override them. */
export function deploymentPageFilter(ownedProjectIds: string[], options: DeploymentPageOptions): Record<string, unknown> {
  const projectIds = options.project?.length
    ? ownedProjectIds.filter((id) => options.project!.includes(id))
    : ownedProjectIds;
  const filter: Record<string, unknown> = { projectId: { $in: projectIds } };
  if (options.states !== undefined) filter.state = { $in: options.states };
  if (options.branch?.length) filter['commit.branch'] = { $in: options.branch };
  if (options.trigger?.length) filter.trigger = { $in: options.trigger };
  if (options.q) {
    const escaped = options.q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    filter.$or = [
      { projectName: { $regex: escaped, $options: 'i' } },
      { 'commit.message': { $regex: escaped, $options: 'i' } },
      { 'commit.sha': { $regex: escaped, $options: 'i' } },
    ];
  }
  return filter;
}

export function deploymentPageSort(sort?: string): Record<string, 1 | -1> {
  const direction = sort === 'created' || sort === 'duration' ? 1 : -1;
  // Stable tie-breaker ensures consistent pages when records share timestamps.
  return sort === 'duration' || sort === '-duration'
    ? { durationSeconds: direction, id: direction }
    : { createdAt: direction, id: direction };
}
