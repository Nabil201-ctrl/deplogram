export type InstanceSpec = {
  instanceId: string;
  hostname: string;
  image: string;
  cpu: number;
  ramMb: number;
  storageGb: number;
  sshPublicKey: string;
  rootPassword?: string;
  nodeId: string;
  /**
   * Capability profile for this instance. Passed through from the plan:
   * "minimal" — strict baseline caps only (default; least privilege).
   * "docker"   — baseline + Docker-in-Docker caps (opt in for DinD plans).
   * "full"     — --privileged (dedicated/single-tenant plans only).
   * Overrides the node's default NAIRACLOUD_INSTANCE_CAP_SET when set.
   */
  capSet?: 'minimal' | 'docker' | 'full';
  /** Public IPv4 of the host node, surfaced in the instance MOTD instead of
   *  the container's docker0 address (172.17.x.x). */
  nodePublicIp?: string;
  /** Friendly name of the host node, shown in the MOTD so users know which
   *  physical machine their instance lives on. */
  nodeName?: string;
  /**
   * Port mappings for publishing container ports to the host. The first entry
   * is always the SSH port (containerPort=22). Additional entries enable
   * services-only deployments (e.g. HTTP 80/443, app ports).
   * If omitted, the agent allocates a single SSH port.
   */
  portMappings?: Array<{ hostPort: number; containerPort: number }>;
  metadata?: Record<string, string>;
};

export type ProviderInstanceRef = {
  instanceId: string;
  nodeId: string;
  provider: string;
  /** Provider/agent-side identifier (container id / name). */
  externalId: string;
  ip?: string | null;
  sshPort?: number | null;
  /** All published port mappings (SSH + any service ports). */
  portMappings?: Array<{ hostPort: number; containerPort: number }>;
};

export type InstanceMetrics = {
  cpuPct: number;
  ramMb: number;
  diskGb: number;
  networkMb: number;
  timestamp: Date;
};

export type InstanceServiceInfo = {
  name: string;
  image: string;
  state: string;
  status: string;
  healthy: boolean;
};

export type InstanceHealth = {
  instanceId: string;
  status: 'healthy' | 'degraded' | 'down' | string;
  running: boolean;
  dockerAvailable: boolean;
  services: InstanceServiceInfo[];
  runningServices: number;
  totalServices: number;
  checkedAt: number;
  message?: string;
  publishedPorts?: Array<{ hostPort: number; containerPort: number; listening: boolean }>;
  sshPort?: number;
  image?: string;
};

export type NodeCapacity = {
  workspaceStorageRecovery?: boolean;
  nodeId: string;
  totalCpu: number;
  totalRamMb: number;
  totalStorageGb: number;
  usedCpu: number;
  usedRamMb: number;
  usedStorageGb: number;
};

/**
 * A Docker container discovered on a node. Includes pre-existing containers
 * the control plane never created, so a newly-added server's sellable
 * capacity reflects what is actually running.
 */
export type ContainerInfo = {
  id: string;
  name: string;
  image: string;
  cpuLimit: number;
  ramMb: number;
  storageGb: number;
};

export type ConsoleStream = {
  /** Agent websocket URL the gateway should proxy. */
  url: string;
  token: string;
};

/**
 * Host-level operations that differ per upstream provider (InterServer vs Contaco).
 * Instance-level ops go through the Go agent regardless of provider.
 */
export type HostOperation = 'reboot' | 'reinstall' | 'resize';

/** A single rule of a per-instance firewall policy (routed-networking only). */
export type FirewallRule = {
  action: 'accept' | 'drop';
  direction: 'inbound' | 'outbound';
  proto: 'tcp' | 'udp' | 'icmp' | 'all';
  port?: number;
  cidr?: string;
  description?: string;
};

/** Routed-networking args. `privateIp` is the container IP the host can reach. */
export type RouteIpArgs = {
  nodeId: string;
  instanceId: string;
  publicIp: string;
  privateIp: string;
};
export type UnrouteIpArgs = { nodeId: string; instanceId: string; publicIp: string };
export type ApplyFirewallArgs = {
  nodeId: string;
  instanceId: string;
  publicIp: string;
  rules: FirewallRule[];
};
