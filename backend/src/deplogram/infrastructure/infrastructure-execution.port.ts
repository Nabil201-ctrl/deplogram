/**
 * Deplogram-owned application contract for durable release execution.
 *
 * The current implementation is the private HMAC control-plane adapter.
 * A native in-process dispatcher/worker can implement this contract later
 * without changing project or deployment orchestration.
 */
export type InfrastructureReleaseEvent = {
  sequence: number;
  step: 'clone' | 'install' | 'build' | 'deploy' | 'runtime';
  state: 'running' | 'succeeded' | 'failed' | 'skipped';
  message: string;
  at: string;
};

export type SubmitInfrastructureRelease = {
  deploymentId: string;
  instanceId: string;
  projectId: string;
  projectName?: string;
  artifactBase64: string;
  sha256: string;
  installCommand?: string | null;
  buildCommand?: string | null;
  outputDirectory?: string | null;
  rootDirectory?: string | null;
  stripTopLevel?: boolean;
  env?: Record<string, string>;
  startCommand: string;
  port: number;
  healthPath?: string;
  customDomains?: string[] | null;
};

export type InfrastructureReleaseResult = {
  id: string;
  deploymentId: string;
  status: string;
  url?: string | null;
  artifactSha256?: string | null;
};

export type InfrastructureReleaseSnapshot = {
  id: string;
  deploymentId: string;
  instanceId: string;
  url?: string | null;
  artifactSha256: string | null;
  status: string;
  isActive: boolean;
  error: string | null;
  events: InfrastructureReleaseEvent[];
  logs?: Array<{
    n: number;
    at: string;
    step: 'clone' | 'install' | 'build' | 'deploy' | 'runtime';
    stream: 'stdout' | 'stderr';
    text: string;
  }>;
};

/**
 * Release execution boundary owned by Deplogram.
 *
 * Implementations must preserve workspace scoping, idempotent deployment IDs,
 * immutable artifact semantics, and the worker's health-check/atomic-activation
 * guarantees. Implementations must never report ACTIVE before activation commits.
 */
export const INFRASTRUCTURE_EXECUTION_PORT = Symbol('INFRASTRUCTURE_EXECUTION_PORT');

export interface InfrastructureExecutionPort {
  submitRelease(input: SubmitInfrastructureRelease, workspaceId: string): Promise<InfrastructureReleaseResult>;
  rollbackRelease(releaseId: string, deploymentId: string, workspaceId: string): Promise<InfrastructureReleaseResult>;
  getRelease(releaseId: string, workspaceId: string, options?: { includeLogs?: boolean }): Promise<InfrastructureReleaseSnapshot>;

  /** Start a command session on a remote instance. Returns a session id. */
  execInstanceStart(instanceId: string, command: string, workspaceId?: string): Promise<{ sessionId: string }>;

  /** Send input bytes to a remote command session's stdin. */
  execInstanceInput(sessionId: string, input: string, workspaceId?: string): Promise<void>;

  /** Poll output lines from a remote command session after the given cursor. */
  execInstanceLogs(
    sessionId: string,
    after: number,
    workspaceId?: string,
  ): Promise<{
    lines: Array<{ n: number; at: string; level: string; source: string; text: string }>;
    done: boolean;
    exitCode: number | null;
  }>;

  /** Kill a remote command session. */
  execInstanceKill(sessionId: string, workspaceId?: string): Promise<void>;
}
