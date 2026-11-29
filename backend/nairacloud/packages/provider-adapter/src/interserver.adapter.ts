import { AgentBackedAdapter, type HostApiClient } from './agent-backed.adapter';
import { AgentClient } from './agent.client';

/**
 * InterServer host adapter. Instance ops go to the Go agent.
 * Host-level ops (reboot the InterServer VPS that is NODE-01) would call
 * InterServer's API here — stubbed until credentials are wired.
 */
export class InterServerAdapter extends AgentBackedAdapter {
  readonly provider = 'interserver';

  constructor(agent: AgentClient, hostApi?: HostApiClient) {
    super(agent, hostApi);
  }
}
