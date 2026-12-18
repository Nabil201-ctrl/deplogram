/**
 * `DatabaseService` is the single persistence entry point used by every feature
 * service and controller. MongoDB is the sole persistence engine. The service
 * fails fast when MongoDB is missing or unreachable, so sessions and workspace
 * ownership cannot silently disappear on a cold start.
 *
 * There is no shared singleton current user: every method takes an explicit
 * `userId` / `workspaceId`, and the HTTP layer resolves the requesting user from
 * the session cookie on each request.
 */
import { Injectable, OnModuleInit, Logger, Inject, forwardRef } from '@nestjs/common';

import { Database, type CodePadMetrics } from './database.js';
import { MongoDatabase } from './mongo-database.js';
import { NairaCloudControlPlaneClient } from '../infrastructure/nairacloud-control-plane.client.js';
import type { GitDirectoryEntry, AccountPreferenceMessage } from '../types.js';

@Injectable()
export class DatabaseService implements OnModuleInit {
  static instance: DatabaseService | null = null;
  private readonly logger = new Logger(DatabaseService.name);
  private db: MongoDatabase;

  constructor(@Inject(forwardRef(() => NairaCloudControlPlaneClient)) private readonly controlPlane: NairaCloudControlPlaneClient) {
    DatabaseService.instance = this;
    const mongoUri = process.env.MONGODB_URI?.trim() || process.env.DATABASE_URL?.trim();
    if (!mongoUri || !/^mongodb(\+srv)?:\/\//i.test(mongoUri)) {
      throw new Error('MongoDB is required. Set MONGODB_URI or DATABASE_URL to a mongodb:// URI.');
    }
    process.env.MONGODB_URI = mongoUri;
    this.db = new MongoDatabase(this.controlPlane);
    return;
  }

  async onModuleInit(): Promise<void> {
    await this.db.connect();
    this.logger.log('Database ready: MongoDB');
  }

  /** The engine currently in use, for tests that need to inspect state. */
  get engine(): Database {
    return this.db;
  }

  // ── auth & users ─────────────────────────────────────────────────────────────

  findUserByEmail(email: string): Promise<import('../types.js').User | undefined> {
    return this.db.findUserByEmail(email);
  }
  getUser(id: string): Promise<import('../types.js').User | undefined> {
    return this.db.getUser(id);
  }
  signUp(input: { name: string; email: string; password: string }): Promise<import('./database.js').AuthResult> {
    return this.db.signUp(input);
  }
  signIn(email: string, password: string): Promise<import('../types.js').Viewer> {
    return this.db.signIn(email, password);
  }
  findOrCreateOAuthUser(email: string, name: string, image: string | null): Promise<import('../types.js').Viewer> {
    return this.db.findOrCreateOAuthUser(email, name, image);
  }
  changePassword(userId: string, current: string, next: string): Promise<void> {
    return this.db.changePassword(userId, current, next);
  }
  deleteAccount(userId: string): Promise<void> {
    return this.db.deleteAccount(userId);
  }

  // ── preferences / account settings ───────────────────────────────────────────

  preferencesOf(userId: string): Promise<import('../types.js').AccountPreferences> {
    return this.db.preferencesOf(userId);
  }
  getAccountSettings(userId: string): Promise<import('../types.js').AccountSettings> {
    return this.db.getAccountSettings(userId);
  }
  updateAccountSettings(userId: string, settings: import('../types.js').AccountSettings): Promise<void> {
    return this.db.updateAccountSettings(userId, settings);
  }

  // ── security / two-factor / notifications ────────────────────────────────────

  getSecurityOverview(userId: string): Promise<import('../account/dto.js').SecurityOverviewDto> {
    return this.db.getSecurityOverview(userId);
  }
  setupTwoFactor(userId: string): Promise<import('../account/dto.js').TwoFactorSetupDto> {
    return this.db.setupTwoFactor(userId);
  }
  enableTwoFactor(userId: string, code: string): Promise<{ recoveryCodes: string[] }> {
    return this.db.enableTwoFactor(userId, code);
  }
  disableTwoFactor(userId: string, code: string): Promise<void> {
    return this.db.disableTwoFactor(userId, code);
  }
  newRecoveryCodes(userId: string): Promise<{ recoveryCodes: string[] }> {
    return this.db.newRecoveryCodes(userId);
  }
  getNotificationSettings(userId: string): Promise<{
    email: string;
    events: Record<string, boolean>;
    digest: 'off' | 'weekly';
  }> {
    return this.db.getNotificationSettings(userId);
  }
  updateNotificationSettings(
    userId: string,
    update: { events?: Partial<Record<string, boolean>>; digest?: 'off' | 'weekly' },
  ): Promise<{
    email: string;
    events: Record<string, boolean>;
    digest: 'off' | 'weekly';
  }> {
    return this.db.updateNotificationSettings(userId, update);
  }

  // ── sessions ─────────────────────────────────────────────────────────────────

  createSession(userId: string, info: import('./database.js').SessionInfo): Promise<string> {
    return this.db.createSession(userId, info);
  }
  getSession(token: string): Promise<{ userId: string } | undefined> {
    return this.db.getSession(token);
  }
  touchSession(token: string): Promise<void> {
    return this.db.touchSession(token);
  }
  getSessions(userId: string): Promise<import('../account/dto.js').SessionDto[]> {
    return this.db.getSessions(userId);
  }
  endSession(token: string): Promise<boolean> {
    return this.db.endSession(token);
  }
  endOtherSessions(currentSessionToken: string): Promise<void> {
    return this.db.endOtherSessions(currentSessionToken);
  }

  // ── workspaces ───────────────────────────────────────────────────────────────

  currentWorkspace(userId: string): Promise<import('../types.js').Workspace> {
    return this.db.currentWorkspace(userId);
  }
  getWorkspace(id: string): Promise<import('../types.js').Workspace | undefined> {
    return this.db.getWorkspace(id);
  }
  listAllWorkspaces(): Promise<import('../types.js').Workspace[]> {
    return this.db.listAllWorkspaces();
  }
  updateWorkspace(
    workspaceId: string,
    update: { lastActiveAt?: string; clusterClosedAt?: string | null; dormantWarningSentAt?: string | null; dormantWarning2SentAt?: string | null },
  ): Promise<void> {
    return this.db.updateWorkspace(workspaceId, update);
  }

  // ── projects ─────────────────────────────────────────────────────────────────

  createProject(
    userId: string,
    input: {
      name: string;
      repositoryId: string;
      branch: string;
      runtime: string;
      config: {
        buildCommand: string | null;
        startCommand: string | null;
        port: number | null;
        rootDirectory: string | null;
      };
      env: { key: string; value: string }[];
      target?: import('../types.js').ProjectDeploymentTarget | null;
    },
    id?: string,
  ): Promise<import('../types.js').Project> {
    return this.db.createProject(userId, input, id);
  }
  getProject(id: string): Promise<import('../types.js').Project | undefined> {
    return this.db.getProject(id);
  }
  listProjects(workspaceId: string): Promise<import('../types.js').Project[]> {
    return this.db.listProjects(workspaceId);
  }
  allProjects(): Promise<import('../types.js').Project[]> {
    return this.db.allProjects();
  }
  updateProject(
    id: string,
    update: {
      name?: string;
      branch?: string;
      config?: {
        buildCommand?: string | null;
        startCommand?: string | null;
        port?: number | null;
        rootDirectory?: string | null;
        customDomains?: string[] | null;
      };
      target?: import('../types.js').ProjectDeploymentTarget | null;
    },
  ): Promise<import('../types.js').Project | undefined> {
    return this.db.updateProject(id, update);
  }

  updateProjectTarget(
    projectId: string,
    target: { provider: 'nairacloud'; resourceId: string; label?: string } | { provider: 'ssh'; resourceId: string; label?: string },
  ): Promise<import('../types.js').Project | undefined> {
    return this.db.updateProject(projectId, { target });
  }
  deleteProject(id: string): Promise<void> {
    return this.db.deleteProject(id);
  }
  getEnvVars(projectId: string): Promise<import('../types.js').EnvVarRecord[]> {
    return this.db.getEnvVars(projectId);
  }
  saveEnvVars(
    projectId: string,
    values: { key: string; value: string | null }[],
  ): Promise<import('../types.js').EnvVarRecord[]> {
    return this.db.saveEnvVars(projectId, values);
  }

  // ── deployments ──────────────────────────────────────────────────────────────

  createDeployment(
    projectId: string,
    options: {
      trigger: import('../types.js').DeploymentTrigger;
      commitSha: string;
      commitMessage: string;
      author: { name: string; avatarUrl: string | null };
      createdAt?: string;
      config?: import('../types.js').DeploymentConfigSnapshot;
      previousLiveId?: string | null;
      branch?: string;
    },
    id?: string,
  ): Promise<import('../types.js').Deployment> {
    return this.db.createDeployment(projectId, options, id);
  }
  getDeployment(id: string): Promise<import('../types.js').Deployment | undefined> {
    return this.db.getDeployment(id);
  }
  deploymentsOfProject(projectId: string): Promise<import('../types.js').Deployment[]> {
    return this.db.deploymentsOfProject(projectId);
  }
  pageDeployments(workspaceId: string, options: import('./deployment-query.js').DeploymentPageOptions) {
    return this.db.pageDeployments(workspaceId, options);
  }
  findGitDeployment(workspaceId: string, projectId: string, sha: string) {
    return this.db.findGitDeployment(workspaceId, projectId, sha);
  }
  allDeployments(workspaceId: string): Promise<import('../types.js').Deployment[]> {
    return this.db.allDeployments(workspaceId);
  }
  latestDeployment(projectId: string): Promise<import('../types.js').Deployment | undefined> {
    return this.db.latestDeployment(projectId);
  }
  markLive(projectId: string, deploymentId: string): Promise<void> {
    return this.db.markLive(projectId, deploymentId);
  }
  rollbackTo(projectId: string, deploymentId: string): Promise<import('../types.js').Deployment | undefined> {
    return this.db.rollbackTo(projectId, deploymentId);
  }
  finishDeployment(deploymentId: string, state: import('../types.js').DeploymentState): Promise<void> {
    return this.db.finishDeployment(deploymentId, state);
  }

  // ── logs ─────────────────────────────────────────────────────────────────────

  appendBuildLog(
    deploymentId: string,
    entries: [import('../types.js').BuildStepId, 'stdout' | 'stderr', string][],
  ): Promise<void> {
    return this.db.appendBuildLog(deploymentId, entries);
  }
  appendRuntimeLog(
    deploymentId: string,
    entries: [import('../types.js').RuntimeLogLevel, import('../types.js').RuntimeLogSource, string][],
  ): Promise<void> {
    return this.db.appendRuntimeLog(deploymentId, entries);
  }
  getBuildLog(
    deploymentId: string,
    after: number,
  ): Promise<{ lines: import('../types.js').BuildLogLine[]; end: number }> {
    return this.db.getBuildLog(deploymentId, after);
  }
  getRuntimeLog(
    deploymentId: string,
    after: number,
  ): Promise<{ lines: import('../types.js').RuntimeLogLine[]; end: number }> {
    return this.db.getRuntimeLog(deploymentId, after);
  }

  // ── activity ─────────────────────────────────────────────────────────────────

  recordActivity(
    actor: import('../types.js').User | null,
    type: import('../types.js').ActivityType,
    projectName: string,
    projectId: string | null,
    deploymentId: string | null,
    detail: string | null,
  ): Promise<void> {
    return this.db.recordActivity(actor, type, projectName, projectId, deploymentId, detail);
  }
  activityPage(
    afterCursor: string | null,
    limit: number,
    workspaceId?: string,
  ): Promise<import('../types.js').ActivityPage> {
    return this.db.activityPage(afterCursor, limit, workspaceId);
  }
  recentActivity(limit: number): Promise<import('../types.js').ActivityEvent[]> {
    return this.db.recentActivity(limit);
  }

  // ── traffic / access log ─────────────────────────────────────────────────────

  appendRequest(
    deployment: import('../types.js').Deployment,
    error: boolean,
    city: string,
    status: number,
    latencyMs: number,
    path: string,
    responseBytes?: number,
  ): Promise<void> {
    return this.db.appendRequest(deployment, error, city, status, latencyMs, path, responseBytes);
  }
  getRequests(): Promise<import('../types.js').TrafficPoint[]> {
    return this.db.getRequests();
  }
  requestsOfProject(projectId: string, since?: string, deploymentId?: string): Promise<import('../types.js').TrafficPoint[]> {
    return this.db.requestsOfProject(projectId, since, deploymentId);
  }
  getLiveDeployments(): Promise<import('../types.js').Deployment[]> {
    return this.db.getLiveDeployments();
  }

  // ── git ──────────────────────────────────────────────────────────────────────

  getConnection(userId: string): Promise<import('../types.js').GitConnection> {
    return this.db.getConnection(userId);
  }
  getRepositories(userId: string, q?: string): Promise<import('../types.js').GitRepository[]> {
    return this.db.getRepositories(userId, q);
  }
  async syncRepositories(userId: string, accessToken: string): Promise<void> {
    return this.db.syncRepositories(userId, accessToken);
  }
  getCollection(name: string) {
    return this.db.getCollection(name);
  }
  getBranches(repositoryId: string, userId?: string): Promise<import('../types.js').GitBranch[]> {
    return this.db.getBranches(repositoryId, userId);
  }
  detect(
    userId: string,
    repositoryId: string,
    branch: string,
    rootDirectory = '',
  ): Promise<import('../types.js').GitDetection> {
    return this.db.detect(userId, repositoryId, branch, rootDirectory);
  }
  disconnectGit(userId: string): Promise<void> {
    return this.db.disconnectGit(userId);
  }
  getGitInstallations(userId: string): Promise<{
    id: number;
    account: string;
    type: 'user' | 'organization';
    repositorySelection: 'all' | 'selected';
    repositories: number;
    installedAt: string;
    settingsUrl: string;
  }[]> {
    return this.db.getGitInstallations(userId);
  }
  githubAuthCallback(code: string, userId: string): Promise<{ userId: string; account: string }> {
    return this.db.githubAuthCallback(code, userId);
  }

  // ── CodePad ──────────────────────────────────────────────────────────────────

  ownsPad(userId: string, id: string): Promise<boolean> {
    return this.db.ownsPad(userId, id);
  }
  ownsRun(userId: string, runId: string, padId?: string): Promise<boolean> {
    return this.db.ownsRun(userId, runId, padId);
  }
  listPads(userId: string): Promise<import('./database.js').CodePadSummary[]> {
    return this.db.listPads(userId);
  }
  getPad(id: string): Promise<import('./database.js').CodePad | undefined> {
    return this.db.getPad(id);
  }
  createPad(
    userId: string,
    name: string,
    template: 'static' | 'node' | 'python',
  ): Promise<import('./database.js').CodePad> {
    return this.db.createPad(userId, name, template);
  }
  updatePad(id: string, name: string): Promise<import('./database.js').CodePad | undefined> {
    return this.db.updatePad(id, name);
  }
  deletePad(id: string): Promise<boolean> {
    return this.db.deletePad(id);
  }
  savePadFile(
    id: string,
    path: string,
    content: string,
  ): Promise<import('./database.js').CodePadFile | undefined> {
    return this.db.savePadFile(id, path, content);
  }
  renamePadFile(
    id: string,
    from: string,
    to: string,
  ): Promise<import('./database.js').CodePad | 'exists' | undefined> {
    return this.db.renamePadFile(id, from, to);
  }
  deletePadFile(id: string, path: string): Promise<import('./database.js').CodePad | undefined> {
    return this.db.deletePadFile(id, path);
  }
  startPadRun(id: string): Promise<string | undefined> {
    return this.db.startPadRun(id);
  }
  stopPadRun(id: string): Promise<void> {
    return this.db.stopPadRun(id);
  }
  getRunLogs(
    id: string,
    after: number,
  ): Promise<{
    lines: import('./database.js').CodePadRunLogLine[];
    done: boolean;
    exitCode: number | null;
  } | undefined> {
    return this.db.getRunLogs(id, after);
  }
  deployPad(
    id: string,
  ): Promise<{ project: import('../types.js').ProjectSummary; deployment: import('../types.js').Deployment } | undefined> {
    return this.db.deployPad(id);
  }
  recordCodePadSample(
    padId: string,
    runId: string,
    cpu: number,
    memory: number,
    at: string,
    sampleId?: string,
  ): Promise<void> {
    return this.db.recordCodePadSample(padId, runId, cpu, memory, at, sampleId);
  }
  getCodePadMetrics(padId: string, range: string): Promise<CodePadMetrics> {
    return this.db.getCodePadMetrics(padId, range);
  }

  // ── storage ──────────────────────────────────────────────────────────────────

  getStorageList(
    path: string,
  ): Promise<{
    path: string;
    items: import('../types.js').StorageItem[];
    public: boolean;
    publicFrom: string | null;
  } | undefined> {
    return this.db.getStorageList(path);
  }

  getStorageUsage(workspaceId: string): Promise<number> {
    return this.db.getStorageUsage(workspaceId);
  }

  searchStorage(q: string): Promise<import('../types.js').StorageItem[]> {
    return this.db.searchStorage(q);
  }
  getStorageFolders(): Promise<string[]> {
    return this.db.getStorageFolders();
  }
  createStorageFolder(path: string): Promise<import('../types.js').StorageItem | 'exists' | 'no-parent'> {
    return this.db.createStorageFolder(path);
  }
  completeStorageUpload(token: string, bytes: ArrayBuffer, workspaceId: string): Promise<import('../types.js').StorageItem | undefined> {
    return this.db.completeStorageUpload(token, bytes, workspaceId);
  }
  createStorageUpload(
    path: string,
    size: number,
    contentType: string,
  ): Promise<{ uploadUrl: string } | undefined> {
    return this.db.createStorageUpload(path, size, contentType);
  }
  renameStorageItem(
    path: string,
    name: string,
    makePublic?: boolean,
  ): Promise<import('../types.js').StorageItem | null | 'exists' | 'missing'> {
    return this.db.renameStorageItem(path, name, makePublic);
  }
  moveStorageItems(paths: string[], to: string): Promise<number | 'bad-target'> {
    return this.db.moveStorageItems(paths, to);
  }
  deleteStorageItems(paths: string[]): Promise<{ deleted: number; freed: number }> {
    return this.db.deleteStorageItems(paths);
  }
  previewStorage(
    path: string,
  ): Promise<{ url: string | null; text: string | null; truncated: boolean } | undefined> {
    return this.db.previewStorage(path);
  }
  downloadStorage(
    path: string,
  ): Promise<{ bytes: Buffer | null; contentType: string | null; name: string | null } | undefined> {
    return this.db.downloadStorage(path);
  }
  resolveStorageLink(token: string): Promise<string | undefined> {
    return this.db.resolveStorageLink(token);
  }
  createStorageLink(
    path: string,
    expiresIn: '1h' | '1d' | '7d',
  ): Promise<{ url: string; expiresAt: string } | undefined> {
    return this.db.createStorageLink(path, expiresIn);
  }

  // ── webhooks ─────────────────────────────────────────────────────────────────

  findWebhookWorkspace(url: string): Promise<string | undefined> {
    return this.db.findWebhookWorkspace(url);
  }
  getWebhookEndpoint(workspaceId: string): Promise<import('../types.js').WebhookEndpoint | null> {
    return this.db.getWebhookEndpoint(workspaceId);
  }
  rotateWebhookEndpoint(workspaceId: string, url: string, onlyIfMissing?: boolean): Promise<import('../types.js').WebhookEndpoint> {
    return this.db.rotateWebhookEndpoint(workspaceId, url, onlyIfMissing);
  }
  listWebhookRequests(workspaceId: string): Promise<import('../types.js').WebhookRequest[]> {
    return this.db.listWebhookRequests(workspaceId);
  }
  clearWebhookRequests(workspaceId: string): Promise<void> {
    return this.db.clearWebhookRequests(workspaceId);
  }
  captureWebhookRequest(
    workspaceId: string,
    request: Omit<import('../types.js').WebhookRequest, 'id' | 'receivedAt'>,
  ): Promise<import('../types.js').WebhookRequest> {
    return this.db.captureWebhookRequest(workspaceId, request);
  }
  getWebhookRequest(workspaceId: string, id: string): Promise<import('../types.js').WebhookRequest | undefined> {
    return this.db.getWebhookRequest(workspaceId, id);
  }

  // ── linked infrastructure providers ──────────────────────────────────────────
  saveNairaCloudConnection(connection: import('./database.js').EncryptedProviderConnection): Promise<void> {
    return this.db.saveNairaCloudConnection(connection);
  }
  getNairaCloudConnection(userId: string): Promise<import('./database.js').EncryptedProviderConnection | undefined> {
    return this.db.getNairaCloudConnection(userId);
  }
  createInfrastructureSshKey(input: Omit<import('./database.js').InfrastructureSshKey, 'id' | 'createdAt'>): Promise<import('./database.js').InfrastructureSshKey> {
    return this.db.createInfrastructureSshKey(input);
  }
  listInfrastructureSshKeys(workspaceId: string): Promise<import('./database.js').InfrastructureSshKey[]> {
    return this.db.listInfrastructureSshKeys(workspaceId);
  }
  deleteInfrastructureSshKey(workspaceId: string, id: string): Promise<boolean> {
    return this.db.deleteInfrastructureSshKey(workspaceId, id);
  }
  createInfrastructureResource(input: Omit<import('./database.js').InfrastructureResource, 'id' | 'createdAt' | 'updatedAt'>): Promise<import('./database.js').InfrastructureResource> {
    return this.db.createInfrastructureResource(input);
  }
  listInfrastructureResources(workspaceId: string, kind?: import('./database.js').InfrastructureResourceKind): Promise<import('./database.js').InfrastructureResource[]> {
    return this.db.listInfrastructureResources(workspaceId, kind);
  }
  getInfrastructureResource(workspaceId: string, id: string): Promise<import('./database.js').InfrastructureResource | undefined> {
    return this.db.getInfrastructureResource(workspaceId, id);
  }
  deleteInfrastructureResource(workspaceId: string, id: string): Promise<boolean> {
    return this.db.deleteInfrastructureResource(workspaceId, id);
  }
  updateInfrastructureResourceStatus(
    workspaceId: string,
    id: string,
    status: import('./database.js').InfrastructureResourceStatus,
  ): Promise<import('./database.js').InfrastructureResource | undefined> {
    return this.db.updateInfrastructureResourceStatus(workspaceId, id, status);
  }
  createInfrastructureTenantMapping(mapping: import('./database.js').InfrastructureTenantMapping): Promise<void> {
    return this.db.createInfrastructureTenantMapping(mapping);
  }
  getInfrastructureTenantMapping(legacyUserId: string): Promise<import('./database.js').InfrastructureTenantMapping | undefined> {
    return this.db.getInfrastructureTenantMapping(legacyUserId);
  }
  getInfrastructureTenantMappingByLegacyOrganizationId(legacyOrganizationId: string): Promise<import('./database.js').InfrastructureTenantMapping | undefined> {
    return this.db.getInfrastructureTenantMappingByLegacyOrganizationId(legacyOrganizationId);
  }
  createInfrastructureOrganizationMapping(mapping: import('./database.js').InfrastructureOrganizationMapping): Promise<void> {
    return this.db.createInfrastructureOrganizationMapping(mapping);
  }
  getInfrastructureOrganizationMapping(legacyOrganizationId: string): Promise<import('./database.js').InfrastructureOrganizationMapping | undefined> {
    return this.db.getInfrastructureOrganizationMapping(legacyOrganizationId);
  }
  getInfrastructureOrganizationMappingByWorkspaceId(workspaceId: string): Promise<import('./database.js').InfrastructureOrganizationMapping | undefined> {
    return this.db.getInfrastructureOrganizationMappingByWorkspaceId(workspaceId);
  }
  deleteNairaCloudConnection(userId: string): Promise<void> {
    return this.db.deleteNairaCloudConnection(userId);
  }

  // ── compute availability ──────────────────────────────────────────────────────

  async hasRunningNodes(): Promise<boolean> {
    return this.db.hasRunningNodes();
  }

  // ── user messages ─────────────────────────────────────────────────────────────

  getUserMessages(userId: string): Promise<import('../types.js').AccountPreferenceMessage[]> {
    return this.db.getUserMessages(userId);
  }
  addUserMessage(userId: string, message: Omit<import('../types.js').AccountPreferenceMessage, 'id' | 'createdAt'>): Promise<void> {
    return this.db.addUserMessage(userId, message);
  }

  // ── APIs ─────────────────────────────────────────────────────────────────────

  listApiKeys(userId: string): Promise<import('../types.js').ApiKey[]> {
    return this.db.listApiKeys(userId);
  }
  createApiKey(userId: string, input: import('../types.js').NewApiKey): Promise<import('../types.js').CreatedApiKey> {
    return this.db.createApiKey(userId, input);
  }
  revokeApiKey(userId: string, id: string): Promise<boolean> {
    return this.db.revokeApiKey(userId, id);
  }
  getApiUsage(): Promise<import('../types.js').ApiUsage> {
    return this.db.getApiUsage();
  }
  listApiRequests(api?: import('../types.js').ApiId): Promise<import('../types.js').ApiRequest[]> {
    return this.db.listApiRequests(api);
  }
  tryApi(
    request: { method: 'GET' | 'POST'; path: string; body?: Record<string, unknown> },
  ): Promise<{ status: number; durationMs: number; body: unknown }> {
    return this.db.tryApi(request);
  }

  // ── Git repository directory listing ───────────────────────────────────────

  getDirectoryContents(
    userId: string,
    repositoryId: string,
    path: string,
    branch: string,
  ): Promise<GitDirectoryEntry[]> {
    return this.db.getDirectoryContents(userId, repositoryId, path, branch);
  }

  setRepositoryRootDirectory(
    userId: string,
    repositoryId: string,
    directoryPath: string,
  ): Promise<void> {
    return this.db.setRepositoryRootDirectory(userId, repositoryId, directoryPath);
  }
}
