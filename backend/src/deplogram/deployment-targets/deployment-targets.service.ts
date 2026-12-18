import { Injectable, Logger } from '@nestjs/common';

import { NairaCloudControlPlaneClient } from '../infrastructure/nairacloud-control-plane.client.js';
import type {
  DeploymentProvidersResponse,
  DeploymentProviderStatus,
} from './deployment-targets.types.js';

/**
 * Reports capabilities backed by the authenticated partner API, not merely
 * by a public health endpoint. NairaCloud can deploy to existing running
 * partner-owned instances; provisioning remains a separate capability.
 */
@Injectable()
export class DeploymentTargetsService {
  private readonly logger = new Logger(DeploymentTargetsService.name);

  constructor(private readonly nairaCloud: NairaCloudControlPlaneClient) {}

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
    const status = await this.nairaCloud.status();
    if (!status.configured) {
      return {
        provider: 'nairacloud',
        label: 'Managed NairaCloud compute',
        state: 'unconfigured',
        enabled: false,
        capabilities: { deploy: false, provision: false },
        message:
          'Configure NAIRACLOUD_API_URL and NAIRACLOUD_PARTNER_TOKEN to deploy to existing NairaCloud instances.',
      };
    }
    if (!status.reachable) {
      this.logger.warn('NairaCloud partner API is not reachable or rejected the configured credential.');
      return {
        provider: 'nairacloud',
        label: 'Managed NairaCloud compute',
        state: 'unreachable',
        enabled: false,
        capabilities: { deploy: false, provision: false },
        message: status.message,
      };
    }
    return {
      provider: 'nairacloud',
      label: 'Managed NairaCloud compute',
      state: 'ready',
      enabled: true,
      capabilities: { deploy: true, provision: status.provisioningEnabled },
      message:
        status.provisioningEnabled
          ? 'Partner API authenticated. Deplogram deploys and provisions NairaCloud compute for this workspace.'
          : 'Partner API authenticated. Deplogram can deploy to existing running NairaCloud instances; new instance provisioning is not enabled here.',
    };
  }
}
