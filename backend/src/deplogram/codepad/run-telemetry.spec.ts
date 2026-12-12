import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { readRunTelemetry, withRunTelemetry } from './run-telemetry.js';

const marker = 'codepad-test';
const available = process.platform === 'linux' && existsSync('/proc/uptime');

function execute(command: string) {
  return new Promise<{ code: number | string | null; stdout: string; stderr: string }>((resolve) => {
    const remoteCommand = `sh -c ${JSON.stringify(withRunTelemetry(command, marker))}`;
    execFile('sh', ['-c', remoteCommand], { timeout: 8_000 }, (error, stdout, stderr) => {
      resolve({ code: error ? error.code ?? null : 0, stdout, stderr });
    });
  });
}

describe('CodePad run telemetry', () => {
  it('handles a split frame and preserves the surrounding command output', () => {
    const first = readRunTelemetry('', 'first line\n\x1ecodepa', marker);
    expect(first.text).toBe('first line\n');
    expect(first.samples).toEqual([]);

    const second = readRunTelemetry(first.pending, 'd-test 1 32.10 45.25\x1f\nsecond line\n', marker);
    expect(second).toEqual({
      text: 'second line\n',
      samples: [{ sequence: 1, cpu: 32.1, memory: 45.25 }],
      pending: '',
    });
  });

  it.skipIf(!available)('measures a real CPU and memory workload inside the run tree', async () => {
    const result = await execute(`printf 'app output\n'; "${process.execPath}" -e '
      const memory = Buffer.alloc(32 * 1024 * 1024, 17)
      const stopAt = Date.now() + 2300
      while (Date.now() < stopAt) Math.sqrt(Math.random())
      process.exitCode = memory[0] === 17 ? 7 : 1
    '`);
    expect(result.code).toBe(7);
    expect(result.stdout).toBe('app output\n');

    const decoded = readRunTelemetry('', result.stderr, marker);
    expect(decoded.text).toBe('');
    expect(decoded.samples.length).toBeGreaterThanOrEqual(2);
    expect(decoded.samples.some((sample) => sample.cpu > 5 && sample.memory >= 32)).toBe(true);
  }, 10_000);

  it.skipIf(!available || !existsSync('/usr/bin/time'))('reports a completed short run when it ends before live sampling', async () => {
    const result = await execute('sleep 0.04; printf short');
    expect(result).toMatchObject({ code: 0, stdout: 'short' });
    expect(readRunTelemetry('', result.stderr, marker).samples).toMatchObject([{ sequence: 1 }]);
  });
});
