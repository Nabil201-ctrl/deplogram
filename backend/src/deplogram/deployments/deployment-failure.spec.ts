import { describe, expect, it } from 'vitest';

import { describeBuildFailure } from './deployment-failure.js';

describe('describeBuildFailure', () => {
  it('explains exit code 137 when the provider message is only the number', () => {
    expect(describeBuildFailure('Release dependency installation failed with exit code 137; application output was withheld to protect environment secrets'))
      .toContain('exit code 137 (killed, likely because it ran out of memory)');
  });

  it('does not repeat an explanation that is already present', () => {
    const message = 'Build failed with exit code 137 (killed, likely out of memory)';
    expect(describeBuildFailure(message)).toBe(message);
  });
});
