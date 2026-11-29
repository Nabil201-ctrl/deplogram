import {
  InMemoryCapacityStore,
  InMemoryIpam,
  InstanceScheduler,
  ProvisioningEngine,
  SecureProvisioningEngine,
  assertOwnership,
  genInstanceId,
  type AuditLog,
  type ComputeNode,
  type FirewallRule,
  type Instance,
  type InstanceCleanUp,
  type InstanceStatus,
  type IPv4,
  type ProviderAdapter,
  type ResourceAsk,
  type Resources,
  type RuntimeRef,
} from '.';

class RoutedAdapter implements ProviderAdapter {
  routed = new Map<string, { publicIp: IPv4; privateIp: string }>();
  async createInstance(i: Instance): Promise<RuntimeRef> {
    return {
      externalId: 'c-' + i.id,
      privateIp: '10.20.0.2',
      publicIp: i.network.publicIp ?? null,
      sshPort: 22,
      ports: [],
    };
  }
  async deleteInstance(): Promise<void> {}
  async startInstance(): Promise<void> {}
  async stopInstance(): Promise<void> {}
  async restartInstance(): Promise<void> {}
  async rebuildInstance(i: Instance, _image: string): Promise<RuntimeRef> {
    return {
      externalId: 'c-' + i.id,
      privateIp: '10.20.0.2',
      publicIp: i.network.publicIp ?? null,
      sshPort: 22,
      ports: [],
    };
  }
  async getMetrics(): Promise<{
    cpuPct: number;
    ramMb: number;
    diskGb: number;
    networkMb: number;
    timestamp: string;
  }> {
    return { cpuPct: 1, ramMb: 100, diskGb: 5, networkMb: 2, timestamp: new Date().toISOString() };
  }
  async getInstanceHealth(): Promise<{
    status: 'healthy' | 'degraded' | 'down';
    running: boolean;
    runtimeAvailable: boolean;
  }> {
    return { status: 'healthy', running: true, runtimeAvailable: true };
  }
  async routeIp(args: {
    nodeId: string;
    instanceId: string;
    publicIp: IPv4;
    privateIp: string;
  }): Promise<void> {
    this.routed.set(args.publicIp, { publicIp: args.publicIp, privateIp: args.privateIp });
  }
  async unrouteIp(_args: { nodeId: string; instanceId: string; publicIp: IPv4 }): Promise<void> {
    this.routed.clear();
  }
  async applyFirewall(_args: {
    nodeId: string;
    instanceId: string;
    publicIp: IPv4;
    rules: FirewallRule[];
  }): Promise<void> {}
  async getNodeCapacity(): Promise<{ cpu: number; ramMb: number; storageGb: number }> {
    return { cpu: 8, ramMb: 32768, storageGb: 500 };
  }
}

const events: unknown[] = [];
const audit: AuditLog = {
  write: (e) => {
    void events.push({ ...e, timestamp: new Date().toISOString() });
  },
  query: async () => events as any[],
};
const cleanup: InstanceCleanUp = {
  releasePorts: async () => {},
  revokeCredentials: async () => {},
  destroyVolumes: async () => {},
  revokeDomains: async () => {},
  dropFirewallRules: async () => {},
};

const NODE: ComputeNode = {
  id: 'n1',
  name: 'NODE-01',
  ip: '185.0.0.10',
  status: 'ONLINE',
  provider: 'nairicloud',
  region: 'us-east',
  total: { cpu: 8, ramMb: 32768, storageGb: 500 },
  reserved: { cpu: 1, ramMb: 4096, storageGb: 50 },
  allocated: { cpu: 0, ramMb: 0, storageGb: 0 },
};

function build() {
  const store = new InMemoryCapacityStore();
  store.setNode(NODE);
  const ipam = new InMemoryIpam();
  const adapter = new RoutedAdapter();
  const assigned: Record<string, { nodeId?: string; publicIp?: IPv4 }> = {};
  const engine = new ProvisioningEngine(
    new InstanceScheduler(store),
    {
      loadProvisionContext: async (id: string): Promise<any> => ({
        id,
        hostname: 'demo-' + id.slice(-4),
        ownerId: 'u1',
        planId: 'p-routed',
        status: assigned[id]?.publicIp ? 'RUNNING' : 'CREATING',
        nodeId: assigned[id]?.nodeId,
        resources: {
          cpu: 1,
          ramMb: 2048,
          storageGb: 40,
          capSet: 'docker',
          networkMode: 'routed',
        } as Resources,
        storage: { volumeId: 'v1', sizeGb: 40, retention: 'retain' },
        network: {
          networkId: 'net-n1',
          privateIp: '10.20.0.2',
          publicIp: assigned[id]?.publicIp,
          firewall: [
            { action: 'accept', direction: 'inbound', proto: 'tcp', port: 22, description: 'SSH' },
          ],
        },
        ask: { cpu: 1, ramMb: 2048, storageGb: 40 } as ResourceAsk,
        image: 'ubuntu-22.04',
        paymentOk: true,
        partnerBuild: false,
      }),
      assignToNode: async (id: string, nodeId: string) => {
        assigned[id] = { ...(assigned[id] ?? {}), nodeId };
      },
      setNetworking: async (
        id: string,
        n: {
          publicIp?: IPv4;
          privateIp: string | null;
          sshPort: number | null;
          portMappings: unknown[];
        },
      ) => {
        assigned[id] = { ...(assigned[id] ?? {}), publicIp: n.publicIp };
      },
      setStatus: async (_id: string, _s: InstanceStatus) => {},
      clearError: async () => {},
      getOwnedIps: async (id: string) => (assigned[id]?.publicIp ? [assigned[id].publicIp!] : []),
      releaseOwnedIp: async (id: string, _ip: IPv4) => {
        if (assigned[id]) delete assigned[id].publicIp;
      },
    },
    { forNode: async () => adapter, nodeMeta: async () => ({ ip: NODE.ip, name: NODE.name }) },
    ipam,
  );
  return { ipam, adapter, secure: new SecureProvisioningEngine(engine, audit, cleanup) };
}

describe('instance-platform engine (routed networking + IPAM + secure cleanup)', () => {
  it('blocks IDOR with a fail-closed NOT_FOUND', () => {
    const target = { id: genInstanceId(), ownerId: 'victim', organizationId: 'orgX' } as Instance;
    expect(() => assertOwnership(target, { userId: 'u-other', role: 'CUSTOMER' })).toThrow(
      /Instance not found/,
    );
    expect(() => assertOwnership(target, { userId: 'victim', role: 'CUSTOMER' })).not.toThrow();
  });

  it('allocates a routed public IP on provision and releases it on destroy', async () => {
    const { ipam, adapter, secure } = build();
    await ipam.createPool('185.0.0.0/28', '185.0.0.1');
    const owner = { userId: 'u1', role: 'CUSTOMER' as const, ip: '10.0.0.1' };

    await secure.provision(owner, 'i1');
    const allocated: IPv4 = [...adapter.routed.keys()][0]!;
    expect(allocated).toBeDefined();
    expect(allocated.startsWith('185.0.0.')).toBe(true);
    expect(await ipam.statusOf(allocated)).toBe('reserved');

    await secure.destroy(owner, 'i1');
    expect(await ipam.statusOf(allocated)).toBe('free');
    expect(adapter.routed.size).toBe(0);

    expect(
      events.some((e: any) => e.action === 'instance_created' && e.resource === 'instance'),
    ).toBe(true);
    expect(
      events.some((e: any) => e.action === 'instance_deleted' && e.resource === 'instance'),
    ).toBe(true);
  });
});
