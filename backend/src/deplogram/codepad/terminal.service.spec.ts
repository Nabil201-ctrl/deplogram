import { describe, expect, it } from 'vitest';

import { cleanLogLine } from './terminal.service.js';

describe('cleanLogLine', () => {
  it('removes cursor-control ANSI sequences emitted by npm', () => {
    expect(cleanLogLine('\u001b[?25l')).toBe('');
    expect(cleanLogLine('\u001b[32madded 52 packages\u001b[39m')).toBe('added 52 packages');
  });

  it('removes npm progress-bar frames', () => {
    expect(cleanLogLine('[..................] | idealTree: buildDeps')).toBe('idealTree: buildDeps');
    expect(cleanLogLine('[##########--------] / idealTree buildDeps')).toBe('idealTree buildDeps');
  });

  it('keeps ordinary log text untouched', () => {
    expect(cleanLogLine('Server running on port 3000')).toBe('Server running on port 3000');
    expect(cleanLogLine('')).toBe('');
  });
});
