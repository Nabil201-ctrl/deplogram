import { describe, expect, it } from 'vitest';

import {
  MAX_SUBMISSION_ATTEMPTS,
  SUBMISSION_BASE_DELAY_MS,
  SUBMISSION_MAX_DELAY_MS,
  submissionAttemptsExhausted,
  submissionBackoffMs,
} from './submission-backoff.js';

const noJitter = () => 0.5;

describe('submissionBackoffMs', () => {
  it('starts at the base delay', () => {
    expect(submissionBackoffMs(1, noJitter)).toBe(SUBMISSION_BASE_DELAY_MS);
  });

  it('doubles each attempt', () => {
    expect(submissionBackoffMs(2, noJitter)).toBe(SUBMISSION_BASE_DELAY_MS * 2);
    expect(submissionBackoffMs(3, noJitter)).toBe(SUBMISSION_BASE_DELAY_MS * 4);
  });

  it('caps the delay so recovery is still tried regularly', () => {
    expect(submissionBackoffMs(20, noJitter)).toBe(SUBMISSION_MAX_DELAY_MS);
    expect(submissionBackoffMs(1000, noJitter)).toBe(SUBMISSION_MAX_DELAY_MS);
  });

  it('adds a bounded jitter', () => {
    const low = submissionBackoffMs(1, () => 0);
    const high = submissionBackoffMs(1, () => 1);
    expect(low).toBeLessThan(SUBMISSION_BASE_DELAY_MS);
    expect(high).toBeGreaterThan(SUBMISSION_BASE_DELAY_MS);
    expect(low).toBeGreaterThanOrEqual(Math.round(SUBMISSION_BASE_DELAY_MS * 0.85));
    expect(high).toBeLessThanOrEqual(Math.round(SUBMISSION_BASE_DELAY_MS * 1.15));
  });

  it('treats invalid attempt numbers as the first attempt', () => {
    expect(submissionBackoffMs(0, noJitter)).toBe(SUBMISSION_BASE_DELAY_MS);
    expect(submissionBackoffMs(-3, noJitter)).toBe(SUBMISSION_BASE_DELAY_MS);
  });
});

describe('submissionAttemptsExhausted', () => {
  it('is false below the limit and true at or above it', () => {
    expect(submissionAttemptsExhausted(MAX_SUBMISSION_ATTEMPTS - 1)).toBe(false);
    expect(submissionAttemptsExhausted(MAX_SUBMISSION_ATTEMPTS)).toBe(true);
    expect(submissionAttemptsExhausted(MAX_SUBMISSION_ATTEMPTS + 1)).toBe(true);
  });
});
