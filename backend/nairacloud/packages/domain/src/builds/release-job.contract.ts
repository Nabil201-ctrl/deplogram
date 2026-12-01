/**
 * Runtime validation for the Redis release-job envelope.
 *
 * BullMQ payloads are persisted data and must not be trusted merely because
 * producers are TypeScript. Version 0 (no schemaVersion) is accepted only for
 * jobs already present during rolling deployments.
 */
export type DeployReleaseJob = {
  schemaVersion: 1;
  releaseId: string;
  partnerId: string;
  idempotencyKey: string;
};

export type LegacyDeployReleaseJob = {
  releaseId: string;
  partnerId: string;
  schemaVersion?: undefined;
  idempotencyKey?: string;
};

export type ReleaseJobPayload = DeployReleaseJob | LegacyDeployReleaseJob;

export const releaseJobId = (releaseId: string): string => `deplogram-release-${releaseId}`;

const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

export function isReleaseJobPayload(value: unknown, queueJobId: string | undefined): value is ReleaseJobPayload {
  if (!value || typeof value !== 'object' || Array.isArray(value) || !queueJobId) return false;

  const payload = value as Record<string, unknown>;
  if (typeof payload.releaseId !== 'string' || !SAFE_ID.test(payload.releaseId)) return false;
  if (typeof payload.partnerId !== 'string' || !SAFE_ID.test(payload.partnerId)) return false;
  if (queueJobId !== releaseJobId(payload.releaseId)) return false;

  // Existing unversioned messages are accepted during the rolling migration.
  if (payload.schemaVersion !== undefined && payload.schemaVersion !== 1) return false;
  if (payload.schemaVersion === 1 && payload.idempotencyKey !== queueJobId) return false;
  if (payload.idempotencyKey !== undefined && payload.idempotencyKey !== queueJobId) return false;

  return true;
}
