import { AgentBackedAdapter, type HostApiClient } from './agent-backed.adapter';
import { AgentClient } from './agent.client';

/**
 * Contabo host adapter. Same agent contract as InterServer; only host-level
 * API calls (Contabo Customer Control Panel API) would differ.
 */
export class ContaboAdapter extends AgentBackedAdapter {
  readonly provider = 'contabo';

  constructor(agent: AgentClient, hostApi?: HostApiClient) {
    super(agent, hostApi);
  }
}
