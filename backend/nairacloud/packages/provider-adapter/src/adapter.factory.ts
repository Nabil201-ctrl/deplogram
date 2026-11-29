import { AppError } from '@nairacloud/common';
import { readFileSync } from 'fs';
import type { ProviderAdapter } from './adapter.interface';
import { AgentClient } from './agent.client';
import { ContaboAdapter } from './contabo.adapter';
import { InterServerAdapter } from './interserver.adapter';
import { ManualAdapter } from './manual.adapter';

function resolveAgentCa(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  if (raw.includes('BEGIN CERTIFICATE') || raw.includes('BEGIN PRIVATE')) return raw;
  try {
    return readFileSync(raw, 'utf8');
  } catch {
    return undefined;
  }
}

export type NodeEndpoint = {
  id: string;
  name: string;
  provider: string;
  agentUrl: string;
  hmacSecret?: string;
};

export class AdapterRegistry {
  private readonly cache = new Map<string, ProviderAdapter>();

  constructor(
    private readonly hmacSecret: string,
    private readonly endpoints: Map<string, NodeEndpoint>,
  ) {}

  forProvider(provider: string, nodeId?: string): ProviderAdapter {
    return this.resolve(provider, nodeId, undefined);
  }

  forNode(node: {
    id: string;
    provider: string;
    agentUrl?: string;
    hmacSecret?: string;
  }): ProviderAdapter {
    if (node.agentUrl) {
      this.endpoints.set(node.id, {
        id: node.id,
        name: node.id,
        provider: node.provider,
        agentUrl: node.agentUrl,
        hmacSecret: node.hmacSecret,
      });
    }
    return this.resolve(node.provider, node.id, node.hmacSecret);
  }

  private resolve(
    provider: string,
    nodeId: string | undefined,
    hmacSecret: string | undefined,
  ): ProviderAdapter {
    const key = nodeId ? `${provider}:${nodeId}` : provider;
    const cached = this.cache.get(key);
    if (cached) return cached;

    const endpoint = this.resolveEndpoint(provider, nodeId);
    const agent = new AgentClient(endpoint.agentUrl, {
      hmacSecret: hmacSecret ?? endpoint.hmacSecret ?? this.hmacSecret,
      tlsCa: resolveAgentCa(process.env.AGENT_TLS_CA),
      tlsSkipVerify: process.env.AGENT_TLS_SKIP_VERIFY === '1',
    });
    const adapter = this.instantiate(provider, agent);
    this.cache.set(key, adapter);
    return adapter;
  }

  private instantiate(provider: string, agent: AgentClient): ProviderAdapter {
    switch (provider.toLowerCase()) {
      case 'interserver':
        return new InterServerAdapter(agent);
      case 'contabo':
        return new ContaboAdapter(agent);
      case 'manual':
        return new ManualAdapter(agent);
      default:
        // Future: 'libvirt' | 'kvm' registers here without control-plane changes.
        throw new AppError(
          'UNSUPPORTED_PROVIDER',
          `No ProviderAdapter registered for "${provider}"`,
          500,
        );
    }
  }

  private resolveEndpoint(provider: string, nodeId?: string): NodeEndpoint {
    if (nodeId) {
      const byId = this.endpoints.get(nodeId);
      if (byId) return byId;
    }
    for (const ep of this.endpoints.values()) {
      if (ep.provider === provider) return ep;
    }
    const fallbackUrl = process.env[`AGENT_URL_${provider.toUpperCase()}`] ?? process.env.AGENT_URL;
    if (fallbackUrl) {
      return {
        id: nodeId ?? provider,
        name: provider,
        provider,
        agentUrl: fallbackUrl,
      };
    }
    throw new AppError(
      'AGENT_UNREACHABLE',
      `No agent endpoint configured for provider=${provider} node=${nodeId ?? '*'}`,
      503,
    );
  }
}
