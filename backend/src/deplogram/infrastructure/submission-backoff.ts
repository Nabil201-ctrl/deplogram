/**
 * Submission retry policy for deployments waiting on the NairaCloud control
 * plane. Transient provider failures should back off instead of being retried
 * by every dashboard poll, and a permanently broken control plane should stop
 * queueing forever and surface a terminal failure.
 */
export const SUBMISSION_BASE_DELAY_MS = 30_000;
export const SUBMISSION_MAX_DELAY_MS = 5 * 60_000;
export const MAX_SUBMISSION_ATTEMPTS = 24;

/**
 * Exponential backoff with a small jitter so many deployments queued during an
 * outage do not retry in lockstep. `attempt` is 1-based.
 */
export function submissionBackoffMs(attempt: number, random: () => number = Math.random): number {
  const exponent = Math.min(Math.max(0, Math.floor(attempt) - 1), 10);
  const base = Math.min(SUBMISSION_BASE_DELAY_MS * 2 ** exponent, SUBMISSION_MAX_DELAY_MS);
  const jitter = 0.85 + Math.min(Math.max(random(), 0), 1) * 0.3;
  return Math.round(base * jitter);
}

export function submissionAttemptsExhausted(attempts: number): boolean {
  return attempts >= MAX_SUBMISSION_ATTEMPTS;
}
