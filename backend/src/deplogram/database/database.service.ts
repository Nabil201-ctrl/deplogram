import { Injectable, OnModuleInit, Logger } from '@nestjs/common';

import { Database } from './database.js';
import { MongoDatabase } from './mongo-database.js';

@Injectable()
export class DatabaseService implements OnModuleInit {
  static instance: DatabaseService | null = null;
  private readonly logger = new Logger(DatabaseService.name);
  private db: MongoDatabase;

  constructor() {
    DatabaseService.instance = this;
    const mongoUri = process.env.MONGODB_URI?.trim() || process.env.DATABASE_URL?.trim();
    if (!mongoUri || !/^mongodb(\+srv)?:\/\//i.test(mongoUri)) {
      if (process.env.NODE_ENV === 'test' || process.env.VITEST === 'true') {
        // MongoDatabase retains an in-memory adapter for isolated unit tests.
        this.db = new MongoDatabase();
        return;
      }
      throw new Error('MongoDB is required. Set MONGODB_URI or DATABASE_URL to a mongodb:// URI.');
    }
    process.env.MONGODB_URI = mongoUri;
    this.db = new MongoDatabase();
  }

  async getDirectoryContents(userId: string, repositoryId: string, path: string, branch?: string): Promise<{ name: string; type: 'file' | 'directory'; path: string; size: number }[]> {
    return this.db.getDirectoryContents(userId, repositoryId, path, branch);
  }

  async setRepositoryRootDirectory(userId: string, repositoryId: string, directoryPath: string): Promise<{ success: true; directoryPath: string }> {
    return this.db.setRepositoryRootDirectory(userId, repositoryId, directoryPath);
  }

  async getRepositories(userId: string, q?: string): Promise<import('../types.js').GitRepository[]> {
    return this.db.getRepositories(userId, q);
  }

  async getRepositoryArchive(userId: string, repositoryId: string, ref: string): Promise<Buffer> {
    return this.db.getRepositoryArchive(userId, repositoryId, ref);
  }

  async getBranches(repositoryId: string): Promise<import('../types.js').GitBranch[]> {
    return this.db.getBranches(repositoryId);
  }

  async detect(repositoryId: string, branch: string, rootDirectory = ''): Promise<import('../types.js').GitDetection> {
    return this.db.detect(repositoryId, branch, rootDirectory);
  }

  async onModuleInit(): Promise<void> {
    await this.db.connect();
    this.logger.log('Database ready: MongoDB');
  }

  get engine(): Database {
    return this.db;
  }

  // ── auth & users ──────────────────────────────────────────────────────

  findUserByEmail(email: string): Promise<import('../types.js').User | undefined> {
    return this.db.findUserByEmail(email);
  }
  getUser(id: string): Promise<import('../types.js').User | undefined> {
    return this.db.getUser(id);
  }
  findUserByResetToken(token: string): Promise<import('../types.js').User | undefined> {
    return this.db.findUserByResetToken(token);
  }

  createSession(viewerId: string, info: import('../types.js').SessionInfo): Promise<string> {
    return this.db.createSession(viewerId, info);
  }
  endSession(token: string): Promise<boolean> {
    return this.db.endSession(token);
  }
  getSession(token: string): Promise<import('../types.js').SessionInfo | null> {
    return this.db.getSession(token);
  }
  touchSession(token: string): Promise<void> {
    return this.db.touchSession(token);
  }

  // ── workspace & profile ─────────────────────────────────────────────

  async createWorkspace(userId: string, name: string): Promise<{ workspaceId: string }> {
    return this.db.createWorkspace(userId, name);
  }
  getWorkspace(userId: string): Promise<import('../types.js').Workspace | undefined> {
    return this.db.getWorkspace(userId);
  }
  async updateWorkspace(workspaceId: string, updates: import('../types.js').UpdateWorkspaceInput): Promise<void> {
    await this.db.updateWorkspace(workspaceId, updates);
  }

  // ── traffic ─────────────────────────────────────────────────────────

  recordTraffic(windowStart: string, workspaceId: string, count: number): Promise<void> {
    return this.db.recordTraffic(windowStart, workspaceId, count);
  }
  getTraffic(windowStart: string, workspaceId?: string): Promise<import('../types.js').TrafficPoint[]> {
    return this.db.getTraffic(windowStart, workspaceId);
  }

  // ── projects ────────────────────────────────────────────────────────

  async createProject(userId: string, input: import('../types.js').CreateProjectInput): Promise<import('../types.js').Project> {
    return this.db.createProject(userId, input);
  }
  currentWorkspace(userId: string): Promise<import('../types.js').Workspace> {
    return this.db.currentWorkspace(userId);
  }

  getProject(projectId: string): Promise<import('../types.js').Project | undefined> {
    return this.db.getProject(projectId);
  }
  listProjects(userId: string): Promise<import('../types.js').Project[]> {
    return this.db.listProjects(userId);
  }
  getEnvVars(projectId: string): Promise<import('../types.js').EnvVarRecord[]> {
    return this.db.getEnvVars(projectId);
  }
  saveEnvVars(projectId: string, values: { key: string; value: string | null }[]): Promise<import('../types.js').EnvVarRecord[]> {
    return this.db.saveEnvVars(projectId, values);
  }

  async updateProject(projectId: string, updates: import('../types.js').UpdateProjectInput): Promise<void> {
    await this.db.updateProject(projectId, updates);
  }
  async deleteProject(projectId: string): Promise<void> {
    await this.db.deleteProject(projectId);
  }

  // ── deployments ───────────────────────────────────────────────────

  async createDeployment(projectId: string, input: Parameters<Database['createDeployment']>[1]): Promise<import('../types.js').Deployment> {
    return this.db.createDeployment(projectId, input);
  }
  getDeployment(deploymentId: string): Promise<import('../types.js').Deployment | undefined> {
    return this.db.getDeployment(deploymentId);
  }
  listDeployments(projectId: string): Promise<import('../types.js').Deployment[]> {
    return this.db.listDeployments(projectId);
  }
  deploymentsOfProject(projectId: string): Promise<import('../types.js').Deployment[]> {
    return this.db.deploymentsOfProject(projectId);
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
  setDeploymentProviderReleaseId(deploymentId: string, releaseId: string): Promise<void> {
    return this.db.setDeploymentProviderReleaseId(deploymentId, releaseId);
  }
  getBuildLog(deploymentId: string, after: number): Promise<{ lines: import('../types.js').BuildLogLine[]; end: number }> {
    return this.db.getBuildLog(deploymentId, after);
  }
  getRuntimeLog(deploymentId: string, after: number): Promise<{ lines: import('../types.js').RuntimeLogLine[]; end: number }> {
    return this.db.getRuntimeLog(deploymentId, after);
  }

  async updateDeploymentStatus(deploymentId: string, status: import('../types.js').DeploymentState): Promise<void> {
    await this.db.updateDeploymentStatus(deploymentId, status);
  }

  // ── git ───────────────────────────────────────────────────────────

  async connectGit(userId: string, code: string): Promise<{ userId: string; account: string }> {
    return this.db.connectGit(userId, code);
  }
  getGitConnection(userId: string): Promise<import('../types.js').GitConnection | null> {
    return this.db.getGitConnection(userId);
  }
  async disconnectGit(userId: string): Promise<void> {
    await this.db.disconnectGit(userId);
  }
  async getGitRepositories(userId: string): Promise<import('../types.js').GitRepository[]> {
    return this.db.getGitRepositories(userId);
  }
  async getGitBranches(repositoryId: string): Promise<import('../types.js').GitBranch[]> {
    return this.db.getGitBranches(repositoryId);
  }
  async detectInstance(infrastructureId: string): Promise<import('../types.js').GitDetection> {
    return this.db.detectInstance(infrastructureId);
  }

  // ── infrastructure (instances) ────────────────────────────────────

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
  deleteInfrastructureResource(workspaceId: string, id: string): Promise<boolean> {
    return this.db.deleteInfrastructureResource(workspaceId, id);
  }
  updateInfrastructureResourceStatus(workspaceId: string, id: string, status: import('./database.js').InfrastructureResourceStatus): Promise<import('./database.js').InfrastructureResource | undefined> {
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
  saveNairaCloudConnection(connection: import('./database.js').EncryptedProviderConnection): Promise<void> {
    return this.db.saveNairaCloudConnection(connection);
  }
  getNairaCloudConnection(userId: string): Promise<import('./database.js').EncryptedProviderConnection | undefined> {
    return this.db.getNairaCloudConnection(userId);
  }
  deleteNairaCloudConnection(userId: string): Promise<void> {
    return this.db.deleteNairaCloudConnection(userId);
  }

  getInfrastructureResource(workspaceId: string, id: string): Promise<import('../types.js').InfrastructureResource | undefined> {
    return this.db.getInfrastructureResource(workspaceId, id);
  }

  async createInfrastructureInstance(userId: string, input: import('../types.js').CreateInfrastructureInstanceInput): Promise<import('../types.js').InfrastructureResource> {
    return this.db.createInfrastructureInstance(userId, input);
  }
  getInfrastructureInstance(workspaceId: string, instanceId: string): Promise<import('../types.js').InfrastructureResource | undefined> {
    return this.db.getInfrastructureInstance(workspaceId, instanceId);
  }
  async listInfrastructureInstances(workspaceId: string): Promise<import('../types.js').InfrastructureResource[]> {
    return this.db.listInfrastructureInstances(workspaceId);
  }
  async updateInfrastructureInstanceStatus(workspaceId: string, instanceId: string, status: string): Promise<void> {
    await this.db.updateInfrastructureInstanceStatus(workspaceId, instanceId, status);
  }
  async deleteInfrastructureInstance(workspaceId: string, instanceId: string): Promise<void> {
    await this.db.deleteInfrastructureInstance(workspaceId, instanceId);
  }

  // ── acme ──────────────────────────────────────────────────────────

  async getCertificate(domain: string): Promise<{ certificate: string; privateKey: string } | undefined> {
    return this.db.getCertificate(domain);
  }
  async storeCertificate(domain: string, certificate: string, privKey: string): Promise<void> {
    await this.db.storeCertificate(domain, certificate, privateKey);
  }
  async deleteCertificate(domain: string): Promise<void> {
    await this.db.deleteCertificate(domain);
  }

  // ── accounts ──────────────────────────────────────────────────────

  async signUp(input: import('../types.js').SignUpInput): Promise<import('../types.js').Viewer> {
    return this.db.signUp(input);
  }
  async signIn(email: string, password: string): Promise<import('../types.js').Viewer> {
    return this.db.signIn(email, password);
  }
  async findOrCreateOAuthUser(email: string, name: string, image: string | null): Promise<import('../types.js').Viewer> {
    return this.db.findOrCreateOAuthUser(email, name, image);
  }

  // ── account settings ──────────────────────────────────────────────

  async getAccountSettings(userId: string): Promise<import('../types.js').AccountSettings> {
    return this.db.getAccountSettings(userId);
  }
  async updateAccountSettings(userId: string, updates: import('../types.js').UpdateAccountSettingsInput): Promise<void> {
    await this.db.updateAccountSettings(userId, updates);
  }
  async deleteAccount(userId: string): Promise<void> {
    await this.db.deleteAccount(userId);
  }

  // ── security ──────────────────────────────────────────────────────

  async getSecurityOverview(userId: string): Promise<import('../types.js').SecurityOverviewDto> {
    return this.db.getSecurityOverview(userId);
  }
  async changePassword(userId: string, currentPassword: string, newPassword: string): Promise<void> {
    await this.db.changePassword(userId, currentPassword, newPassword);
  }
  async setupTwoFactor(userId: string): Promise<{ secret: string; qrCodeUrl: string }> {
    return this.db.setupTwoFactor(userId);
  }
  async enableTwoFactor(userId: string, code: string): Promise<void> {
    await this.db.enableTwoFactor(userId, code);
  }
  async disableTwoFactor(userId: string): Promise<void> {
    await this.db.disableTwoFactor(userId);
  }
  async newRecoveryCodes(userId: string): Promise<string[]> {
    return this.db.newRecoveryCodes(userId);
  }

  // ── sessions ──────────────────────────────────────────────────────

  async getSessions(userId: string): Promise<import('../types.js').SessionInfo[]> {
    return this.db.getSessions(userId);
  }
  async endOtherSessions(currentToken?: string): Promise<void> {
    await this.db.endOtherSessions(currentToken);
  }

  // ── storage ───────────────────────────────────────────────────────

  getRequests(): Promise<import('../types.js').TrafficPoint[]> {
    return this.db.getRequests();
  }
  requestsOfProject(projectId: string): Promise<import('../types.js').TrafficPoint[]> {
    return this.db.requestsOfProject(projectId);
  }
  getLiveDeployments(): Promise<import('../types.js').Deployment[]> {
    return this.db.getLiveDeployments();
  }

  async createStorageUpload(input: import('../types.js').CreateStorageUploadInput): Promise<import('../types.js').StorageUploadInfo> {
    return this.db.createStorageUpload(input);
  }
  async completeStorageUpload(token: string, size: number): Promise<import('../types.js').StorageObject> {
    return this.db.completeStorageUpload(token, size);
  }
  async renameStorageItem(path: string, name: string, makePublic: boolean): Promise<void> {
    await this.db.renameStorageItem(path, name, makePublic);
  }
  async moveStorageItems(sourcePaths: string[], targetPath: string): Promise<void> {
    await this.db.moveStorageItems(sourcePaths, targetPath);
  }
  async previewStorage(path: string): Promise<import('../types.js').StorageObject | undefined> {
    return this.db.previewStorage(path);
  }
  async getStorageList(userId: string, directoryId?: string): Promise<import('../types.js').StorageObject[]> {
    return this.db.getStorageList(userId, directoryId);
  }
  async getStorageFolders(userId: string): Promise<import('../types.js').StorageObject[]> {
    return this.db.getStorageFolders(userId);
  }
  async searchStorage(userId: string, query: string): Promise<import('../types.js').StorageObject[]> {
    return this.db.searchStorage(userId, query);
  }
  async deleteStorageItems(items: string[]): Promise<void> {
    await this.db.deleteStorageItems(items);
  }


}