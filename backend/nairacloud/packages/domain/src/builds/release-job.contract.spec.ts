import { isReleaseJobPayload, releaseJobId } from './release-job.contract';

describe('release job contract', () => {
  const releaseId = '65f1a2b3c4d5e6f789012345';
  const partnerId = '65f1a2b3c4d5e6f789012346';
  const jobId = releaseJobId(releaseId);

  it('accepts a valid versioned release job', () => {
    expect(isReleaseJobPayload({
      schemaVersion: 1,
      releaseId,
      partnerId,
      idempotencyKey: jobId,
    }, jobId)).toBe(true);
  });

  it('accepts an already-enqueued unversioned job during migration', () => {
    expect(isReleaseJobPayload({ releaseId, partnerId }, jobId)).toBe(true);
  });

  it('rejects a queue ID that targets a different release', () => {
    expect(isReleaseJobPayload({
      schemaVersion: 1,
      releaseId,
      partnerId,
      idempotencyKey: jobId,
    }, releaseJobId('different-release'))).toBe(false);
  });

  it('rejects unsupported schema versions and mismatched idempotency keys', () => {
    expect(isReleaseJobPayload({
      schemaVersion: 2,
      releaseId,
      partnerId,
      idempotencyKey: jobId,
    }, jobId)).toBe(false);
    expect(isReleaseJobPayload({
      schemaVersion: 1,
      releaseId,
      partnerId,
      idempotencyKey: 'another-job',
    }, jobId)).toBe(false);
  });

  it('rejects missing, malformed, and non-object payloads', () => {
    expect(isReleaseJobPayload(null, jobId)).toBe(false);
    expect(isReleaseJobPayload([], jobId)).toBe(false);
    expect(isReleaseJobPayload({ releaseId, partnerId: '' }, jobId)).toBe(false);
    expect(isReleaseJobPayload({ releaseId: '../escape', partnerId }, jobId)).toBe(false);
    expect(isReleaseJobPayload({ releaseId, partnerId }, undefined)).toBe(false);
  });
});
