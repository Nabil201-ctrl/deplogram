/** Bound local concurrency so a misconfigured replica cannot overload compute. */
export function buildWorkerConcurrency(raw?: string): number {
  if (raw === undefined || raw.trim() === '') return 10;
  const count = Number(raw);
  if (!Number.isInteger(count) || count < 1 || count > 50) {
    throw new Error('BUILD_WORKER_CONCURRENCY must be an integer from 1 to 50');
  }
  return count;
}

/** Shared BullMQ limit across replicas. No value leaves the existing limit unchanged. */
export function globalBuildConcurrency(raw?: string): number | undefined {
  if (raw === undefined || raw.trim() === '') return undefined;
  const count = Number(raw);
  if (!Number.isInteger(count) || count < 1 || count > 500) {
    throw new Error('BUILD_GLOBAL_CONCURRENCY must be an integer from 1 to 500');
  }
  return count;
}
