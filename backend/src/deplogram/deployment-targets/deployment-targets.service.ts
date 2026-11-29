import { Injectable, Logger } from '@nestjs/common';

import type {
  DeploymentProvidersResponse,
  DeploymentProviderStatus,
} from './deployment-targets.types.js';

const HEALTH_TIMEOUT_MS = 3_000;

/**
 * Provider discovery is deliberately read-only. A healthy NairaCloud API does
 * not mean Deplogram is authorized to provision billable resources; that
 * requires a separately designed service identity and customer-ownership map.
 */
@Injectable()
export class DeploymentTargetsService {
  private readonly logger = new Logger(DeploymentTargetsService.name);

  async providers(): Promise<DeploymentProvidersResponse> {
    const checkedAt = new Date().toISOString();
    const [ssh, nairacloud] = await Promise.all([
      Promise.resolve(this.sshStatus()),
      this.nairaCloudStatus(),
    ]);

    return { providers: [ssh, nairacloud], checkedAt };
  }

  private sshStatus(): DeploymentProviderStatus {
    return {
      provider: 'ssh',
      label: 'External server (SSH)',
      state: 'not_implemented',
      enabled: false,
      capabilities: { deploy: false, provision: false },
      message:
        'SSH deployment is not enabled yet. Host-key verification, credential storage and an isolated deploy runner must be implemented first.',
    };
  }

  private async nairaCloudStatus(): Promise<DeploymentProviderStatus> {
    const configuredUrl = process.env.NAIRACLOUD_API_URL?.trim();
    if (!configuredUrl) {
      return {
        provider: 'nairacloud',
        label: 'Managed NairaCloud compute',
        state: 'unconfigured',
        enabled: false,
        capabilities: { deploy: false, provision: false },
        message: 'Set NAIRACLOUD_API_URL to enable the read-only control-plane health check.',
      };
    }

    const healthUrl = this.healthUrl(configuredUrl);
    if (!healthUrl) {
      return {
        provider: 'nairacloud',
        label: 'Managed NairaCloud compute',
        state: 'unconfigured',
        enabled: false,
        capabilities: { deploy: false, provision: false },
        message: 'NAIRACLOUD_API_URL must be an HTTPS origin (HTTP localhost is allowed outside production).',
      };
    }

    try {
      const response = await fetch(healthUrl, {
        method: 'GET',
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS),
        cache: 'no-store',
        redirect: 'error',
      });

      if (!response.ok) {
        this.logger.warn(`NairaCloud health check returned HTTP ${response.status}`);
        return {
          provider: 'nairacloud',
          label: 'Managed NairaCloud compute',
          state: 'unreachable',
          enabled: false,
          capabilities: { deploy: false, provision: false },
          message: 'The NairaCloud control plane did not report a healthy response.',
        };
      }

      return {
        provider: 'nairacloud',
        label: 'Managed NairaCloud compute',
        state: 'ready',
        enabled: false,
        capabilities: { deploy: false, provision: false },
        message:
          'NairaCloud health endpoint is reachable. Provisioning and deployment remain disabled until service authentication and ownership mapping are implemented.',
      };
    } catch (error) {
      this.logger.warn(
        `NairaCloud health check failed: ${error instanceof Error ? error.name : 'unknown error'}`,
      );
      return {
        provider: 'nairacloud',
        label: 'Managed NairaCloud compute',
        state: 'unreachable',
        enabled: false,
        capabilities: { deploy: false, provision: false },
        message: 'Could not reach the NairaCloud control plane within the health-check timeout.',
      };
    }
  }

  /**
   * Only environment-controlled origins are accepted. The caller cannot supply
   * a URL, preventing this endpoint from becoming an SSRF proxy.
   */
  private healthUrl(value: string): string | null {
    try {
      const url = new URL(value);
      const localHttp =
        process.env.NODE_ENV !== 'production' &&
        url.protocol === 'http:' &&
        ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);

      if (
        (!localHttp && url.protocol !== 'https:') ||
        url.username ||
        url.password ||
        url.search ||
        url.hash ||
        (url.pathname !== '/' && url.pathname !== '')
      ) {
        return null;
      }

      return new URL('/health', url.origin).toString();
    } catch {
      return null;
    }
  }
}
