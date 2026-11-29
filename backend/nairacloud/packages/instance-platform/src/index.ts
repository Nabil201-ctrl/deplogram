/**
 * Instance platform — runtime-agnostic domain types and engine.
 *
 * The control plane reasons about Instances; the concrete execution
 * environment (Docker/containerd/KVM) lives behind a ProviderAdapter.
 */

// Instance model
export type {
  Instance,
  Resources,
  StorageSpec,
  PublishedPort,
  NetworkSpec,
  DeploymentRef,
  DeploymentSource,
  RuntimeRef,
} from './instance';

// Lifecycle state machine
export type { InstanceStatus, TRANSITIONS } from './lifecycle';
export { canTransition as assertTransition } from './lifecycle';

// Scheduler / placement
export type { ResourceAsk, ComputeNode, ScheduleResult } from './scheduler';
export { fits, remainingRam, selectNode } from './scheduler';

// Networking + IPAM (routed networking)
export * from './network';
export * from './ipam';

// Compute adapter (runtime-agnostic; includes NetworkOps for routed IPs)
export type {
  ProviderAdapter,
  InstanceOperation,
  InstanceMetrics,
  InstanceHealth,
  NetworkOps,
} from './adapter';

// Engine
export * from './engine/scheduler';
export * from './engine/provisioning';

// Control plane: billing gate + IPAM + scheduler composition over the engine
export {
  ControlPlane,
  ControlPlaneError,
  type InstanceAddress,
  type NodeNetworks,
  type ComputeNode as ComputeNodeWithNetworks,
} from './control-plane';
export type { Plan, BillingLedger, DebitResult, Wallet } from './billing';

// Security
export * from './security';
