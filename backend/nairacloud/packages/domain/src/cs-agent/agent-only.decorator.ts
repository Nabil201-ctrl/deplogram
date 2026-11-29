import { SetMetadata } from '@nestjs/common';

export const AGENT_ONLY_KEY = 'agentOnly';

/** Route may be called with an nc_agent_ key without X-NairaCloud-Customer-* headers. */
export const AgentOnly = () => SetMetadata(AGENT_ONLY_KEY, true);
