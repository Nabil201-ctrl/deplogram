import type { MigrationCompatibility } from '@nairacloud/mongoose';

export type SourceConnection = {
  host: string;
  port: number;
  username: string;
  authMethod: 'ssh-key' | 'ssh-password';
  label?: string;
  hostKeyFingerprint?: string;
};

export type DiscoveredRuntime = {
  name: string;
  version: string;
};

export type DiscoveredApplicationKind =
  'node' | 'python' | 'php' | 'go' | 'docker' | 'docker-compose' | 'unknown';

export type DiscoveredManager = 'pm2' | 'systemd' | 'docker' | 'compose' | 'unknown';

export type DiscoveredApplication = {
  id: string;
  name: string;
  kind: DiscoveredApplicationKind;
  manager: DiscoveredManager;
  rootPath?: string;
  entrypoint?: string;
  port?: number;
  envFiles: string[];
  envKeys: string[];
  dependencies: string[];
  persistentPaths: string[];
  databaseIds: string[];
  domains: string[];
  migratable: boolean;
  requiresDocker: boolean;
  requiresPrivileged: boolean;
  notes: string[];
};

export type DiscoveredDatabaseEngine = 'postgresql' | 'mysql' | 'mongodb' | 'redis' | 'unknown';

export type DiscoveredDatabase = {
  id: string;
  engine: DiscoveredDatabaseEngine;
  version?: string;
  name?: string;
  port?: number;
  dataPath?: string;
  envFile?: string;
  envKey?: string;
  migratable: boolean;
  notes: string[];
};

export type DiscoveredContainer = {
  id: string;
  name: string;
  image: string;
  ports: string;
  status: string;
  composeProject?: string;
};

export type DiscoveredVolume = {
  name: string;
  driver: string;
};

export type DiscoveredProxy = {
  type: 'nginx' | 'apache' | 'unknown';
  serverNames: string[];
  upstreams: string[];
  roots: string[];
  listens: string[];
  configFiles: string[];
};

export type DiscoveredCron = {
  source: string;
  schedule: string;
  command: string;
};

export type SourceInfo = {
  hostname?: string;
  os?: string;
  osVersion?: string;
  kernel?: string;
  arch?: string;
  cpu?: number;
  memoryMb?: number;
  disks: Array<{ mount: string; sizeKb?: number; usedKb?: number; availableKb?: number }>;
};

export type MigrationRequirements = {
  cpu: number;
  ramMb: number;
  storageGb: number;
  needsDocker: boolean;
  needsPrivileged: boolean;
};

export type ApplicationAssessment = {
  applicationId: string;
  name: string;
  compatibility: MigrationCompatibility;
  requiresDocker: boolean;
  requiresPrivileged: boolean;
  reasons: string[];
  recommendedRuntime: string;
};

export type MigrationCompatibilityReport = {
  generatedAt: string;
  destinationInstanceId?: string;
  destinationNodeId?: string;
  destinationNodeName?: string;
  targetCluster?: {
    nodeId: string;
    nodeName: string;
    runtime: string;
    allowsContainerization: boolean;
    region?: string;
  };
  selectedCapSet: 'minimal' | 'docker';
  applications: ApplicationAssessment[];
  databases: Array<{
    databaseId: string;
    engine: string;
    compatibility: MigrationCompatibility;
    reasons: string[];
  }>;
  requirements: MigrationRequirements;
  ready: boolean;
  blockers: string[];
  warnings: string[];
};

export type MigrationAiInsights = {
  summary: string;
  highlights: string[];
  risks: string[];
  nextSteps: string[];
  model?: string;
  generatedAt: string;
};

export type MigrationManifestData = {
  source: SourceInfo;
  runtimes: DiscoveredRuntime[];
  applications: DiscoveredApplication[];
  databases: DiscoveredDatabase[];
  containers: DiscoveredContainer[];
  volumes: DiscoveredVolume[];
  networking: {
    proxies: DiscoveredProxy[];
    domains: string[];
    openPorts: Array<{ address: string; port: number; process?: string }>;
  };
  cron: DiscoveredCron[];
  requirements: MigrationRequirements;
  warnings: string[];
  aiInsights?: MigrationAiInsights | null;
};

/** Parsed result of one read-only discovery run. */
export type RawDiscovery = {
  sections: Record<string, string>;
  collectedAt: Date;
};
