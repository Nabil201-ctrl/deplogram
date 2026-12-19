import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  RUNTIME_BOOTSTRAP_VERSION,
  runtimeBootstrapCommand,
  runtimeBootstrapEnabled,
  runtimeBootstrapScript,
  shellQuote,
} from './runtime-bootstrap.js';

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('runtimeBootstrapScript', () => {
  it('installs every runtime Deplogram deploys', () => {
    const script = runtimeBootstrapScript();
    expect(script).toContain('nodejs');
    expect(script).toContain('python3');
    expect(script).toContain('golang-go');
    expect(script).toContain('php-cli');
    expect(script).toContain('composer');
  });

  it('installs Node 22 instead of the distro Node 18', () => {
    const script = runtimeBootstrapScript();
    expect(script).toContain('deb.nodesource.com/setup_22.x');
    expect(script).toContain('-lt 20');
  });

  it('is idempotent through a guest-side version marker', () => {
    const script = runtimeBootstrapScript();
    expect(script).toContain('/opt/nairacloud/.deplogram-runtimes');
    expect(script).toContain(`VERSION=${RUNTIME_BOOTSTRAP_VERSION}`);
    expect(script).toContain('exit 0');
  });

  it('allows global pip installs used by the Python deploy command', () => {
    expect(runtimeBootstrapScript()).toContain('break-system-packages = true');
  });
});

describe('runtimeBootstrapCommand', () => {
  it('ships the script base64-encoded so the exec wrapper cannot alter it', () => {
    const command = runtimeBootstrapCommand();
    expect(command).toMatch(/^printf %s [A-Za-z0-9+/=]+ \| base64 -d \| \/bin\/bash -l$/);
    expect(command).not.toContain('\n');
    expect(command).not.toContain('$');
    const encoded = command.split(' ')[2];
    expect(Buffer.from(encoded, 'base64').toString('utf8')).toBe(runtimeBootstrapScript());
  });
});

describe('shellQuote', () => {
  it('quotes embedded apostrophes safely', () => {
    expect(shellQuote("it's")).toBe("'it'\\''s'");
  });
});

describe('runtimeBootstrapEnabled', () => {
  it('can be disabled for controlled environments', () => {
    expect(runtimeBootstrapEnabled()).toBe(true);
    vi.stubEnv('DEPLOGRAM_RUNTIME_BOOTSTRAP', 'false');
    expect(runtimeBootstrapEnabled()).toBe(false);
  });
});
