import { AgentBackedAdapter, type HostApiClient } from './agent-backed.adapter';
import { AgentClient } from './agent.client';

/**
 * Manual/self-managed host adapter. Instance lifecycle ops always go to the
 * Go node agent (Docker); provider-specific host APIs (reboot, resize)
 * are not available for manually-provisioned hosts.
 */
export class ManualAdapter extends AgentBackedAdapter {
  readonly provider = 'manual';

  constructor(agent: AgentClient, hostApi?: HostApiClient) {
    super(agent, hostApi);
  }
}
