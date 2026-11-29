/**
 * Instance platform — runtime-agnostic domain types.
 *
 * These describe an Instance from the customer's perspective: a bounded amount
 * of resources, durable storage, a network identity, and a deployment surface.
 * The concrete execution environment (Docker, containerd, KVM/libvirt) lives
 * behind a ProviderAdapter and never appears here.
 *
 * Mirrors the real Backend interfaces in
 * `backend/packages/provider-adapter/src/types.ts` and
 * `backend/packages/mongoose/src/schemas.ts`, cleaned to the instance-first
 * abstraction.
 */
import type { InstanceStatus } from './lifecycle';
import type { InstanceNetwork } from './network';

/** What a customer buys. The runtime is an implementation detail. */
export type Instance = {
  id: string;
  hostname: string;
  ownerId: string;
  organizationId?: string;
  planId: string;

  /** Current lifecycle state — see ./lifecycle. */
  status: InstanceStatus;

  /** Where the instance currently runs. Undefined when not placed. */
  nodeId?: string;

  /** Node-local runtime identifier. Never shown to customers. */
  providerRef?: string;
  /** Logical image being run (e.g. `ubuntu-22.04`). */
  image?: string;

  /** Host node's public IPv4, surfaced in the instance MOTD. */
  nodePublicIp?: string;
  /** Host node friendly name, surfaced in the instance MOTD. */
  nodeName?: string;

  /** Published ports (SSH first) as currently bound on the host. */
  portMappings?: PublishedPort[];

  /**
   * Runtime-agnostic resources granted to this instance, derived from the
   * plan: CPU shares/units, RAM, storage size, and the capability profile.
   */
  resources: Resources;

  /** Durable storage owned by this instance (survives rebuild/restart). */
  storage: StorageSpec;

  /** Network identity: private IP + optional routed public IP + firewall. */
  network: InstanceNetwork;

  /** Deployment state for this instance (code/image references). */
  deployment?: DeploymentRef;

  /** Customer-facing error, set when status === ERROR. */
  errorMessage?: string;
};

/** Compute, memory, and isolation posture granted to the instance. */
export type Resources = {
  cpu: number;
  ramMb: number;
  storageGb: number;
  /** Isolation/capability profile. `full` = privileged, dedicated plans only. */
  capSet: 'minimal' | 'docker' | 'full';
  /**
   * Whether this instance gets a dedicated, routed public IPv4 (`routed`) or
   * shares the node's public IP over an allocated host port (`shared`).
   */
  networkMode: 'shared' | 'routed';
};

/** The durable data backing an instance, decoupled from any runtime/container. */
export type StorageSpec = {
  /** Unique, stable identifier of the persistent volume. */
  volumeId: string;
  /** Size in GB, sourced from the plan. */
  sizeGb: number;
  /** Whether a stop/rebuild retains data. Destroyed on delete. */
  retention: 'retain' | 'destroy';
  /**
   * Encryption key handle / KMS reference (the platform never stores keys here).
   * Undefined in test/dev.
   */
  encryptionKeyId?: string;
};

/** An explicitly published port. Customers only see what they opt into. */
export type PublishedPort = {
  /** Host-side allocated port the customer connects to. */
  hostPort: number;
  /** Port inside the instance's runtime. */
  containerPort: number;
  /** Protocol (tcp/udp). */
  protocol: 'tcp' | 'udp';
  /** What this port is exposed for (ssh, http, https, …). */
  purpose: 'ssh' | 'http' | 'https' | 'app' | string;
};

/** The instance's first-class network identity. */
export type NetworkSpec = {
  /** Stable DNS name / hostname surfaced to the customer. */
  hostname: string;
  /** Published ports. The first entry is always SSH. */
  ports: PublishedPort[];
  /** Domains routed to this instance (managed by the platform's proxy). */
  domains: string[];
};

/**
 * A deployment bound to the instance, not to a host.
 * Delivery methods: SSH, file upload, Git push-to-deploy, image ref.
 */
export type DeploymentRef = {
  /** Last applied deployment identifier. */
  deploymentId: string;
  /** What was delivered: an image ref, git sha, or 'upload'/'ssh'. */
  source: DeploymentSource;
  /** When it was applied. */
  appliedAt: string;
};

export type DeploymentSource =
  | { kind: 'image'; image: string }
  | { kind: 'git'; ref: string; provider: string }
  | { kind: 'upload' }
  | { kind: 'ssh' };

/**
 * Node-local runtime reference returned by the compute node for an instance it
 * is running. Contains no customer-meaningful data beyond the published
 * identity — the `externalId` is node-local and never shown to customers.
 */
export type RuntimeRef = {
  externalId: string;
  /** Private IP the instance has on the node's data network. */
  privateIp: string | null;
  /** Routed public IPv4 once assigned (null for shared-mode instances). */
  publicIp: string | null;
  sshPort: number | null;
  ports: PublishedPort[];
};
