import { describe, expect, it } from 'vitest';

import {
  cleanPadDirectoryCommand,
  npmInstallCommand,
  packageFingerprint,
  padDirectoryCommand,
  stopPreviousRunCommand,
} from './pad-workdir.js';

const manifest = { path: 'package.json', content: '{"dependencies":{"express":"^4"}}' };
const lock = { path: 'package-lock.json', content: '{"lockfileVersion":3}' };

describe('packageFingerprint', () => {
  it('is stable regardless of file order', () => {
    expect(packageFingerprint([manifest, lock])).toBe(packageFingerprint([lock, manifest]));
  });

  it('changes when the manifest changes', () => {
    const changed = { ...manifest, content: '{"dependencies":{"express":"^5"}}' };
    expect(packageFingerprint([manifest])).not.toBe(packageFingerprint([changed]));
  });

  it('is empty when there is no manifest', () => {
    expect(packageFingerprint([{ path: 'index.js', content: 'console.log(1)' }])).toBe('');
  });
});

describe('npmInstallCommand', () => {
  it('uses npm ci when a lockfile exists', () => {
    expect(npmInstallCommand([manifest, lock])).toContain('npm ci');
  });

  it('uses npm install without a lockfile', () => {
    const command = npmInstallCommand([manifest]);
    expect(command).toContain('npm install');
    expect(command).toContain('--no-progress');
    expect(command).toContain('--loglevel=error');
  });

  it('does nothing when there is no manifest', () => {
    expect(npmInstallCommand([{ path: 'index.js', content: '' }])).toBe('');
  });
});

describe('stopPreviousRunCommand', () => {
  it('does not use pkill -f, which can match its own shell', () => {
    expect(stopPreviousRunCommand()).not.toContain('pkill -f');
  });

  it('checks the process cwd before killing to avoid PID reuse', () => {
    expect(stopPreviousRunCommand()).toContain('/proc/$p/cwd');
  });

  it('only frees the port for processes in this pad directory', () => {
    expect(stopPreviousRunCommand()).toContain('lsof -ti tcp:3000');
    expect(stopPreviousRunCommand()).toContain('/proc/$pid/cwd');
  });
});

describe('padDirectoryCommand', () => {
  it('uses a writable per-user directory instead of /opt', () => {
    const command = padDirectoryCommand('pad_abc123');
    expect(command).toContain('$HOME/.deplogram/codepad/');
    expect(command).not.toContain('/opt/');
  });
});

describe('cleanPadDirectoryCommand', () => {
  it('preserves installed dependencies and the install fingerprint', () => {
    const command = cleanPadDirectoryCommand();
    expect(command).toContain('! -name node_modules');
    expect(command).toContain('! -name .package-hash');
  });
});
