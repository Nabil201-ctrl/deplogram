import type { InfrastructureResourceStatus } from '../database/database.js';

export function normalizeInstanceStatus(status: string | undefined): InfrastructureResourceStatus {
  switch (status?.toLowerCase()) {
    case 'running':
    case 'active':
      return 'running';
    case 'creating':
    case 'provisioning':
    case 'starting':
    case 'installing':
    case 'booting':
    case 'waitlisted':
    case 'rebuilding':
    case 'restarting':
    case 'stopping':
      return 'provisioning';
    case 'stopped':
      return 'stopped';
    case 'failed':
    case 'error':
    case 'deleted':
      return 'failed';
    case 'deleting':
      return 'deleting';
    default:
      return 'unknown';
  }
}

/**
 * True when NairaCloud reports that the host backing an instance cannot take
 * traffic. The container record may still say RUNNING, so only the node's
 * effective health is authoritative. A missing status means "unknown" and is
 * deliberately not treated as unhealthy.
 */
export function isInstanceNodeUnavailable(
  instance: { nodeStatus?: string | null } | null | undefined,
): boolean {
  const status = instance?.nodeStatus?.trim().toUpperCase();
  return Boolean(status) && status !== 'ONLINE';
}

