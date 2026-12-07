/**
 * MongoDB implementation of the `Database` abstraction.
 *
 * Used when `MONGODB_URI` is set. Each entity type is stored in its own
 * collection. Sessions are JWTs stored as server-side session rows
 * (revocable, listed per user). MongoDB connection errors are fatal; the API
 * never falls back to a process-local store that would lose sessions on a cold start.
 */
import { BadRequestException, Injectable, Logger, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { MongoClient, type Db } from 'mongodb';
import * as bcrypt from 'bcryptjs';
import jwt, { type JwtPayload } from 'jsonwebtoken';

import { Database, type AuthResult, type SessionInfo } from './database.js';
import type { CodePad, CodePadFile, CodePadSummary } from './database.js';
import {
  AccountPreferences,
  AccountSettings,
  ActivityEvent,
  ActivityPage,
  ActivityType,
  ApiId,
  ApiKey,
  ApiRequest,
  ApiUsage,
  API_IDS,
  BuildLogLine,
  BuildStepId,
  CreatedApiKey,
  Deployment,
  DeploymentConfigSnapshot,
  DeploymentState,
  DeploymentTrigger,
  EnvVarRecord,
  GitBranch,
  GitConnection,
  GitDetection,
  GitRepository,
  NewApiKey,
  Project,
  ProjectEnvVar,
  ProjectSummary,
  RuntimeLogLevel,
  RuntimeLogSource,
  RuntimeLogLine,
  StorageItem,
  TrafficPoint,
  User,
  Viewer,
  WebhookEndpoint,
  WebhookRequest,
  Workspace,
} from '../types.js';
import {
  SecurityOverviewDto,
  SessionDto,
  TwoFactorSetupDto,
} from '../account/dto.js';

const BCRYPT_ROUNDS = 10;
const SESSION_MAX_AGE_SECONDS = 60 * 60 * 24 * 30;

function isoNow(): string {
  return new Date().toISOString();
}

function newId(prefix: string): string {
  return `${prefix}_${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36)}`;
}

/** BSON returns binary values as `Binary`; normalise either shape to a Buffer. */
function toBuffer(value: unknown): Buffer | null {
  if (!value) return null;
  if (Buffer.isBuffer(value)) return value;
  const binary = value as { buffer?: Uint8Array };
  if (binary.buffer) return Buffer.from(binary.buffer);
  return Buffer.from(value as ArrayLike<number>);
}

function jwtSecret(): string {
  const secret = process.env.JWT_SECRET;
  if (!secret) throw new Error('JWT_SECRET env var is required');
  return secret;
}

function signSessionToken(userId: string, jti: string): string {
  return jwt.sign({ sub: userId, jti }, jwtSecret(), {
    expiresIn: SESSION_MAX_AGE_SECONDS,
    issuer: 'deplogram',
  });
}

function decodeSessionToken(token: string): { userId: string; jti: string } | null {
  try {
    const payload = jwt.verify(token, jwtSecret(), { issuer: 'deplogram' }) as JwtPayload & {
      sub: string;
      jti: string;
    };
    return { userId: payload.sub, jti: payload.jti };
  } catch {
    return null;
  }
}

interface UserDoc {
  _id: any;
  id: string;
  email: string;
  name: string;
  image: string | null;
  passwordHash: string | null;
  createdAt: string;
}

interface SessionDoc {
  _id: any;
  id: string;
  token: string;
  userId: string;
  browser: string;
  os: string;
  device: 'desktop' | 'mobile';
  location: string | null;
  ip: string;
  lastActiveAt: string;
  createdAt: string;
  current: boolean;
  revokedAt: string | null;
}

interface WorkspaceDoc {
  _id: any;
  id: string;
  name: string;
  kind: 'personal' | 'team';
  plan: string;
  ownerId: string;
  createdAt: string;
}

interface ProjectDoc {
  _id: any;
  id: string;
  workspaceId: string;
  name: string;
  runtime: string;
  state: DeploymentState;
  url: string | null;
  repository: string;
  branch: string;
  updatedAt: string;
  createdAt: string;
  liveDeploymentId: string | null;
  envCount: number;
  config: DeploymentConfigSnapshot;
  env: ProjectEnvVar[];
  target?: import('../types.js').ProjectDeploymentTarget | null;
}

interface DeploymentDoc {
  _id: any;
  id: string;
  projectId: string;
  projectName: string;
  runtime: string;
  state: DeploymentState;
  live: boolean;
  commit: { sha: string; message: string; branch: string; author: { name: string; avatarUrl: string | null } };
  trigger: DeploymentTrigger;
  createdAt: string;
  durationSeconds: number | null;
  url: string | null;
  config: DeploymentConfigSnapshot;
  previousLiveId: string | null;
  providerReleaseId: string | null;
}

interface GitRepositoryDoc {
  _id: any;
  id: string;
  userId: string;
  fullName: string;
  private: boolean;
  defaultBranch: string;
  updatedAt: string;
  pushedAt?: string;
  createdAt?: string;
  activityAt?: string;
  projectId: string | null;
}

interface GitBranchDoc {
  _id: any;
  repositoryId: string;
  name: string;
  commit: { sha: string; message: string };
}

interface ActivityDoc {
  _id: any;
  id: string;
  at: string;
  type: ActivityType;
  actor: { name: string };
  workspaceId: string | null;
  project: { id: string | null; name: string } | null;
  deployment: {
    id: string;
    sha: string;
    message: string;
    branch: string;
    state: DeploymentState;
    trigger: DeploymentTrigger;
  } | null;
  detail: string | null;
}

interface RequestDoc {
  _id: any;
  deploymentId: string;
  projectId: string;
  error: boolean;
  city: string;
  status: number;
  latencyMs: number;
  path: string;
  at: string;
}

interface PreferenceDoc {
  _id: any;
  userId: string;
  defaultRuntime: string;
  deploymentEmails: boolean;
  productUpdates: boolean;
}

interface StorageDoc {
  _id: any;
  path: string;
  kind: 'folder' | 'file';
  name: string;
  size: number;
  contentType: string | null;
  items: number | null;
  createdAt: string;
  updatedAt: string;
  thumbnailUrl: string | null;
  public: boolean;
  publicUrl: string | null;
}

interface StorageContentDoc {
  _id: any;
  path: string;
  bytes: Buffer | null;
  text: string | null;
  url: string | null;
}

interface StorageLinkDoc {
  _id: any;
  token: string;
  path: string;
  size: number;
  contentType: string;
}

interface PadDoc {
  _id: any;
  id: string;
  userId: string;
  name: string;
  runtime: string;
  entry: string;
  projectId: string | null;
  updatedAt: string;
  files: CodePadFile[];
}

interface ApiKeyDoc {
  _id: any;
  id: string;
  name: string;
  prefix: string;
  mode: 'live' | 'test';
  access: ApiId[];
  createdAt: string;
  lastUsedAt: string | null;
  createdBy: string;
  secret: string;
}

interface ApiRequestDoc {
  _id: any;
  id: string;
  api: ApiId;
  method: 'GET' | 'POST';
  path: string;
  status: number;
  durationMs: number;
  keyPrefix: string;
  mode: 'live' | 'test';
  at: string;
}

interface WebhookRequestDoc {
  _id: any;
  id: string;
  method: string;
  path: string;
  query: [string, string][];
  headers: [string, string][];
  body: string;
  contentType: string | null;
  size: number;
  ip: string;
  receivedAt: string;
}

const MAX_REQUEST_LOG = 5000;
const MAX_ACTIVITY_LOG = 500;

@Injectable()
export class MongoDatabase implements Database {
  private readonly logger = new Logger(MongoDatabase.name);
  private client: MongoClient | null = null;
  private db: Db | null = null;
  private connected = false;

  /** Exposes a named collection to controlled migration utilities. */
  getCollection(name: string): any {
    return this.collection(name);
  }

  private collection(name: string): any {
    if (!this.db) throw new Error('Mongo not connected');
    return this.db.collection(name);
  }

  async connect(): Promise<void> {
    const uri = process.env.MONGODB_URI;
    if (!uri) throw new Error('MONGODB_URI not set');
    const timeout = new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error('Mongo connection timeout')), 8000)
    );
    this.client = await Promise.race([MongoClient.connect(uri), timeout]);
    this.db = this.client.db();
    await this.collection('users').createIndex({ email: 1 }, { unique: true });
    await this.collection('workspaces').createIndex({ ownerId: 1 });
    await this.collection('sessions').createIndex({ id: 1 }, { unique: true });
    await this.collection('sessions').createIndex({ userId: 1, revokedAt: 1 });
    await this.collection('projects').createIndex({ workspaceId: 1, id: 1 }, { unique: true });
    await this.collection('repositories').createIndex({ userId: 1, id: 1 }, { unique: true });
    await this.collection('activity').createIndex({ workspaceId: 1, at: -1 });
    await this.collection('requests').createIndex({ deploymentId: 1, at: -1 });
    await this.collection('infrastructureTenantMappings').createIndex({ legacyUserId: 1 }, { unique: true });
    await this.collection('infrastructureOrganizationMappings').createIndex({ legacyOrganizationId: 1 }, { unique: true });
    await this.collection('infrastructureSshKeys').createIndex({ workspaceId: 1, fingerprint: 1 }, { unique: true });
    await this.collection('infrastructureResources').createIndex({ workspaceId: 1, kind: 1, legacyResourceId: 1 }, { unique: true, partialFilterExpression: { legacyResourceId: { $type: 'string' } } });
    await this.collection('storageItems').createIndex({ path: 1 }, { unique: true });
    await this.collection('storageItems').createIndex({ name: 1 });
    await this.collection('storageContents').createIndex({ path: 1 }, { unique: true });
    await this.collection('storageLinks').createIndex({ token: 1 }, { unique: true });
    this.connected = true;
    this.logger.log('Connected to MongoDB');
  }

  // ── helpers ──────────────────────────────────────────────────────────────────

  private hashPassword(password: string): Promise<string> {
    return bcrypt.hash(password, BCRYPT_ROUNDS);
  }

  private verifyPassword(password: string, hash: string | null): Promise<boolean> {
    if (!hash) return Promise.resolve(false);
    return bcrypt.compare(password, hash);
  }

  private async createSessionAuth(userId: string, name: string, email: string, image: string | null): Promise<AuthResult> {
    const jti = newId('sess');
    const token = signSessionToken(userId, jti);
    const now = isoNow();
    const session: SessionDoc = {
      _id: jti,
      id: jti,
      token,
      userId,
      browser: 'unknown',
      os: 'unknown',
      device: 'desktop',
      location: null,
      ip: '0.0.0.0',
      lastActiveAt: now,
      createdAt: now,
      current: true,
      revokedAt: null,
    };

    await this.collection('sessions').insertOne(session);
    await this.collection('sessions').updateMany(
      { userId, _id: { $ne: jti } },
      { $set: { current: false } }
    );

    const viewer: Viewer = { id: userId, name, email, image };
    return { viewer, sessionToken: token };
  }

  private toViewer(doc: UserDoc | null): Viewer | null {
    if (!doc) return null;
    return { id: doc.id, name: doc.name, email: doc.email, image: doc.image };
  }

  // ── auth & users ─────────────────────────────────────────────────────────────

  async findUserByEmail(email: string): Promise<User | undefined> {
    const needle = email.toLowerCase();
    const doc = await this.collection('users').findOne({ email: needle });
    if (!doc) return undefined;
    const { passwordHash, ...rest } = doc;
    return rest as unknown as User;
  }

  async getUser(id: string): Promise<User | undefined> {
    const doc = await this.collection('users').findOne({ id });
    if (!doc) return undefined;
    const { passwordHash, ...rest } = doc;
    return rest as unknown as User;
  }

  async signUp(input: { name: string; email: string; password: string }): Promise<AuthResult> {
    const email = input.email.trim().toLowerCase();
    const existing = await this.findUserByEmail(email);
    if (existing) throw new Error('Email already registered');
    const passwordHash = await this.hashPassword(input.password);
    const id = newId('user');
    const now = isoNow();
    const user: UserDoc = {
      _id: id,
      id,
      email,
      name: input.name.trim(),
      image: null,
      passwordHash,
      createdAt: now,
    };
    await this.collection('users').insertOne(user);
    await this.ensurePersonalWorkspace(id, id, now);
    const viewer: Viewer = { id, name: input.name.trim(), email, image: null };
    return this.createSessionAuth(id, input.name.trim(), email, null);
  }

  async signIn(email: string, password: string): Promise<Viewer> {
    const row = await this.findUserRowByEmail(email);
    if (!row || !(await this.verifyPassword(password, row.passwordHash))) {
      throw new Error('Invalid email or password');
    }
    return { id: row.id, name: row.name, email: row.email, image: row.image };
  }

  async findOrCreateOAuthUser(email: string, name: string, image: string | null): Promise<Viewer> {
    const normalized = email.toLowerCase();
    const existing = await this.findUserRowByEmail(normalized);
    if (existing) return { id: existing.id, name: existing.name, email: existing.email, image: existing.image };
    const id = newId('user');
    const now = isoNow();
    const user: UserDoc = {
      _id: id,
      id,
      email: normalized,
      name: name.trim(),
      image,
      passwordHash: null,
      createdAt: now,
    };
    await this.collection('users').insertOne(user);
    await this.ensurePersonalWorkspace(id, id, now);
    return { id, name: name.trim(), email: normalized, image };
  }

  private findUserRowByEmail(email: string): Promise<UserDoc | undefined> {
    const needle = email.toLowerCase();
    return this.collection('users').findOne({ email: needle }) as unknown as Promise<UserDoc | undefined>;
  }

  async changePassword(userId: string, current: string, next: string): Promise<void> {
    const doc = await this.collection('users').findOne({ id: userId });
    if (!doc || !(await bcrypt.compare(current, doc.passwordHash ?? ''))) {
      throw new Error('Current password is incorrect');
    }
    const passwordHash = await this.hashPassword(next);
    await this.collection('users').updateOne({ id: userId }, { $set: { passwordHash } });
    return;
  }

  async deleteAccount(userId: string): Promise<void> {
    const workspaceId = await this.collection('workspaces').findOne({ ownerId: userId })?.id;
    await this.collection('users').deleteOne({ id: userId });
    await this.collection('sessions').deleteMany({ userId });
    await this.collection('nairaCloudConnections').deleteOne({ userId });
    if (workspaceId) {
      await this.collection('workspaces').deleteOne({ id: workspaceId });
      await this.collection('projects').deleteMany({ workspaceId });
    }
    return;
  }

  // ── preferences / account settings ───────────────────────────────────────────

  async preferencesOf(userId: string): Promise<AccountPreferences> {
    let doc = await this.collection('preferences').findOne({ userId });
    if (!doc) {
      const prefs: AccountPreferences = { defaultRuntime: 'nextjs', deploymentEmails: true, productUpdates: true };
      await this.collection('preferences').insertOne({ _id: newId('pref'), userId, ...prefs } as any);
      return prefs;
    }
    return { defaultRuntime: doc.defaultRuntime, deploymentEmails: doc.deploymentEmails, productUpdates: doc.productUpdates };
  }

  async getAccountSettings(userId: string): Promise<AccountSettings> {
    const user = await this.getUser(userId);
    if (!user) throw new Error('Not signed in');
    const preferences = await this.preferencesOf(userId);
    return {
      name: user.name,
      email: user.email,
      preferences: {
        defaultRuntime: preferences.defaultRuntime,
        deploymentEmails: preferences.deploymentEmails,
        productUpdates: preferences.productUpdates,
      },
    };
  }

  async updateAccountSettings(userId: string, settings: AccountSettings): Promise<void> {
    const user = await this.collection('users').findOne({ id: userId });
    if (!user) throw new Error('Not signed in');
    await this.collection('users').updateOne({ id: userId }, { $set: { name: settings.name } });
    const prefs = await this.collection('preferences').findOne({ userId });
    if (prefs) {
      await this.collection('preferences').updateOne(
        { userId },
        { $set: { defaultRuntime: settings.preferences.defaultRuntime, deploymentEmails: settings.preferences.deploymentEmails, productUpdates: settings.preferences.productUpdates } }
      );
    } else {
      await this.collection('preferences').insertOne({
        _id: newId('pref'),
        userId,
        defaultRuntime: settings.preferences.defaultRuntime,
        deploymentEmails: settings.preferences.deploymentEmails,
        productUpdates: settings.preferences.productUpdates,
      } as any);
    }
    return;
  }

  // ── security / two-factor / notifications ────────────────────────────────────

  async getSecurityOverview(userId: string): Promise<SecurityOverviewDto> {
    const user = await this.collection('users').findOne({ id: userId });
    return {
      passwordChangedAt: user?.passwordChangedAt ?? null,
      twoFactor: {
        enabled: user?.twoFactorEnabled ?? false,
        enabledAt: user?.twoFactorEnabledAt ?? null,
        recoveryCodesLeft: user?.recoveryCodes?.length ?? 0,
      },
    };
  }

  async setupTwoFactor(userId: string): Promise<TwoFactorSetupDto> {
    const secret = Array.from({ length: 32 }, () =>
      'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'[Math.floor(Math.random() * 32)],
    ).join('');
    return {
      secret,
      otpauthUrl: `otpauth://totp/Deplogram:${encodeURIComponent(userId)}?secret=${secret}`,
    };
  }

  async enableTwoFactor(userId: string, code: string): Promise<{ recoveryCodes: string[] }> {
    if (!/^\d{6}$/.test(code)) throw new Error('Invalid code');
    const recoveryCodes = Array.from({ length: 10 }, () =>
      Array.from({ length: 8 }, () =>
        'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'[Math.floor(Math.random() * 36)],
      ).join(''),
    );
    await this.collection('users').updateOne(
      { id: userId },
      { $set: { twoFactorEnabled: true, twoFactorEnabledAt: isoNow(), recoveryCodes } },
    );
    return { recoveryCodes };
  }

  async disableTwoFactor(userId: string, code: string): Promise<void> {
    if (!/^\d{6}$/.test(code)) throw new Error('Invalid code');
    await this.collection('users').updateOne(
      { id: userId },
      { $set: { twoFactorEnabled: false, twoFactorEnabledAt: null, recoveryCodes: [] } },
    );
  }

  async newRecoveryCodes(userId: string): Promise<{ recoveryCodes: string[] }> {
    const user = await this.collection('users').findOne({ id: userId });
    if (!user?.twoFactorEnabled) throw new Error('Two-factor is not enabled');
    const recoveryCodes = Array.from({ length: 10 }, () =>
      Array.from({ length: 8 }, () =>
        'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'[Math.floor(Math.random() * 36)],
      ).join(''),
    );
    await this.collection('users').updateOne(
      { id: userId },
      { $set: { recoveryCodes } },
    );
    return { recoveryCodes };
  }

  async getNotificationSettings(userId: string): Promise<{ email: string; events: Record<string, boolean>; digest: 'off' | 'weekly' }> {
    const doc = await this.collection('users').findOne({ id: userId });
    return {
      email: doc?.email ?? '',
      events: doc?.notificationSettings?.events ?? {},
      digest: doc?.notificationSettings?.digest ?? 'off',
    };
  }

  async updateNotificationSettings(
    userId: string,
    update: { events?: Partial<Record<string, boolean>>; digest?: 'off' | 'weekly' },
  ): Promise<{ email: string; events: Record<string, boolean>; digest: 'off' | 'weekly' }> {
    const doc = await this.collection('users').findOne({ id: userId });
    const current = doc?.notificationSettings ?? { events: {}, digest: 'off' };
    const mergedEvents: Record<string, boolean> = { ...current.events, ...(update.events ?? {}) };
    const digest = update.digest ?? current.digest;
    await this.collection('users').updateOne(
      { id: userId },
      { $set: { notificationSettings: { events: mergedEvents, digest } } },
    );
    return { email: doc?.email ?? '', events: mergedEvents, digest };
  }

  // ── sessions ─────────────────────────────────────────────────────────────────

  async createSession(userId: string, info: SessionInfo): Promise<string> {
    const jti = newId('sess');
    const token = signSessionToken(userId, jti);
    const now = isoNow();
    const session: SessionDoc = {
      _id: jti,
      id: jti,
      token,
      userId,
      browser: info.browser,
      os: info.os,
      device: info.device,
      location: info.location,
      ip: info.ip,
      lastActiveAt: now,
      createdAt: now,
      current: true,
      revokedAt: null,
    };
    await this.collection('sessions').insertOne(session);
    await this.collection('sessions').updateMany(
      { userId, _id: { $ne: jti } },
      { $set: { current: false } }
    );
    return token;
  }

  async getSession(token: string): Promise<{ userId: string } | undefined> {
    const decoded = decodeSessionToken(token);
    if (!decoded) return undefined;
    const doc = await this.collection('sessions').findOne({ id: decoded.jti, userId: decoded.userId, revokedAt: null });
    if (!doc) return undefined;
    return { userId: doc.userId };
  }

  async touchSession(token: string): Promise<void> {
    const decoded = decodeSessionToken(token);
    if (!decoded) return;
    const now = isoNow();
    await this.collection('sessions').updateOne({ id: decoded.jti }, { $set: { lastActiveAt: now } });
  }

  async getSessions(userId: string): Promise<SessionDto[]> {
    const docs = await this.collection('sessions').find({ userId }).sort({ createdAt: -1 }).toArray();
    return docs.map((d: any) => ({ id: d.id, browser: d.browser, os: d.os, device: d.device, location: d.location, ip: d.ip, lastActiveAt: d.lastActiveAt, createdAt: d.createdAt, current: d.current }));
  }

  async endSession(token: string): Promise<boolean> {
    const decoded = decodeSessionToken(token);
    if (!decoded) return false;
    const res = await this.collection('sessions').updateOne({ id: decoded.jti }, { $set: { revokedAt: isoNow(), current: false } });
    return res.modifiedCount > 0;
  }

  async endOtherSessions(currentSessionToken: string): Promise<void> {
    const decoded = decodeSessionToken(currentSessionToken);
    if (!decoded) return;
    await this.collection('sessions').updateMany({ userId: decoded.userId, _id: { $ne: decoded.jti } }, { $set: { revokedAt: isoNow(), current: false } });
  }

  // ── workspaces ───────────────────────────────────────────────────────────────

  async currentWorkspace(userId: string): Promise<Workspace> {
    const doc = await this.collection('workspaces').findOne({ ownerId: userId });
    if (!doc) throw new Error('Workspace not found');
    return { id: doc.id, name: doc.name, kind: doc.kind, plan: doc.plan as any, ownerId: doc.ownerId };
  }

  async getWorkspace(id: string): Promise<Workspace | undefined> {
    const doc = await this.collection('workspaces').findOne({ id });
    if (!doc) return undefined;
    return { id: doc.id, name: doc.name, kind: doc.kind, plan: doc.plan as any, ownerId: doc.ownerId };
  }

  private async ensurePersonalWorkspace(userId: string, ownerId: string, now: string): Promise<void> {
    const id = newId('workspace');
    const workspace: WorkspaceDoc = {
      _id: id,
      id,
      name: `${ownerId}'s workspace`,
      kind: 'personal',
      plan: 'free',
      ownerId,
      createdAt: now,
    };
    await this.collection('workspaces').insertOne(workspace);
  }

  // ── projects ─────────────────────────────────────────────────────────────────

  async createProject(
    userId: string,
    input: {
      name: string;
      repositoryId: string;
      branch: string;
      runtime: string;
      config: {
        installCommand?: string | null;
        buildCommand: string | null;
        outputDirectory?: string | null;
        startCommand: string | null;
        port: number | null;
        rootDirectory?: string | null;
        healthPath?: string | null;
        customDomains?: string[] | null;
      };
      env: { key: string; value: string }[];
      target?: import('../types.js').ProjectDeploymentTarget | null;
    },
    id?: string,
  ): Promise<Project> {
    const projectId = id ?? newId('project');
    const workspaceId = (await this.currentWorkspace(userId)).id;
    const now = isoNow();
    const project: ProjectDoc = {
      _id: projectId,
      id: projectId,
      workspaceId,
      name: input.name,
      runtime: input.runtime,
      state: 'QUEUED',
      url: null,
      repository: input.repositoryId,
      branch: input.branch,
      updatedAt: now,
      createdAt: now,
      liveDeploymentId: null,
      envCount: input.env.length,
      config: {
        runtimeVersion: input.runtime,
        installCommand: input.config.installCommand ?? null,
        buildCommand: input.config.buildCommand,
        outputDirectory: input.config.outputDirectory ?? null,
        startCommand: input.config.startCommand,
        port: input.config.port,
        rootDirectory: input.config.rootDirectory ?? null,
        healthPath: input.config.healthPath ?? null,
        customDomains: input.config.customDomains ?? null,
      },
      env: input.env.map((e: { key: string; value: string }) => ({ key: e.key, value: e.value, updatedAt: now })),
      target: input.target ?? null,
    };
    await this.collection('projects').insertOne(project);
    return {
      id: projectId,
      name: project.name,
      runtime: project.runtime,
      state: project.state,
      url: project.url,
      repository: project.repository,
      branch: project.branch,
      updatedAt: project.updatedAt,
      latest: null,
      recent: [],
      createdAt: project.createdAt,
      liveDeploymentId: project.liveDeploymentId,
      envCount: project.envCount,
      config: project.config,
      env: project.env,
      target: project.target ?? null,
      workspaceId,
    };
  }

  async getProject(id: string): Promise<Project | undefined> {
    const doc = await this.collection('projects').findOne({ id });
    if (!doc) return undefined;
    return this.docToProject(doc);
  }

  private docToProject(doc: ProjectDoc): Project {
    const workspaceId = doc.workspaceId;
    return {
      id: doc.id,
      name: doc.name,
      runtime: doc.runtime,
      state: doc.state,
      url: doc.url,
      repository: doc.repository,
      branch: doc.branch,
      updatedAt: doc.updatedAt,
      latest: null,
      recent: [],
      createdAt: doc.createdAt,
      liveDeploymentId: doc.liveDeploymentId,
      envCount: doc.envCount,
      config: doc.config,
      env: doc.env,
      target: doc.target ?? null,
      workspaceId,
    };
  }

  async listProjects(workspaceId: string): Promise<Project[]> {
    const docs = await this.collection('projects').find({ workspaceId }).toArray();
    return docs.map((d: any) => this.docToProject(d));
  }

  async updateProject(
    id: string,
    update: {
      name?: string;
      branch?: string;
      target?: { provider: 'nairacloud'; resourceId: string; label: string; tier?: 'free' | 'paid' } | null;
      config?: {
        installCommand?: string | null;
        buildCommand?: string | null;
        outputDirectory?: string | null;
        startCommand?: string | null;
        port?: number | null;
        rootDirectory?: string | null;
        healthPath?: string | null;
        customDomains?: string[] | null;
      };
    },
  ): Promise<Project | undefined> {
    const set: Record<string, unknown> = { updatedAt: isoNow() };
    if (update.name !== undefined) set.name = update.name;
    if (update.branch !== undefined) set.branch = update.branch;
    if (update.target !== undefined) set.target = update.target;
    if (update.config) {
      if (update.config.installCommand !== undefined) set['config.installCommand'] = update.config.installCommand;
      if (update.config.buildCommand !== undefined) set['config.buildCommand'] = update.config.buildCommand;
      if (update.config.outputDirectory !== undefined) set['config.outputDirectory'] = update.config.outputDirectory;
      if (update.config.startCommand !== undefined) set['config.startCommand'] = update.config.startCommand;
      if (update.config.port !== undefined) set['config.port'] = update.config.port;
      if (update.config.rootDirectory !== undefined) set['config.rootDirectory'] = update.config.rootDirectory;
      if (update.config.healthPath !== undefined) set['config.healthPath'] = update.config.healthPath;
      if (update.config.customDomains !== undefined) set['config.customDomains'] = update.config.customDomains;
    }
    await this.collection('projects').updateOne({ id }, { $set: set });
    const doc = await this.collection('projects').findOne({ id });
    if (!doc) return undefined;
    return this.docToProject(doc);
  }

  async deleteProject(id: string): Promise<void> {
    await this.collection('projects').deleteOne({ id });
    await this.collection('deployments').deleteMany({ projectId: id });
    return;
  }

  async getEnvVars(projectId: string): Promise<EnvVarRecord[]> {
    const doc = await this.collection('projects').findOne({ id: projectId });
    if (!doc) return [];
    return doc.env.map((e: any) => ({ key: e.key, updatedAt: e.updatedAt }));
  }

  async saveEnvVars(
    projectId: string,
    values: { key: string; value: string | null }[],
  ): Promise<EnvVarRecord[]> {
    const now = isoNow();
    const env = values.map(v => ({ key: v.key, value: v.value, updatedAt: now }));
    await this.collection('projects').updateOne({ id: projectId }, { $set: { env, updatedAt: now } });
    return env.map(e => ({ key: e.key, updatedAt: e.updatedAt }));
  }

  // ── deployments ──────────────────────────────────────────────────────────────

  async createDeployment(
    projectId: string,
    options: {
      trigger: DeploymentTrigger;
      commitSha: string;
      commitMessage: string;
      author: { name: string; avatarUrl: string | null };
      createdAt?: string;
      config?: DeploymentConfigSnapshot;
      previousLiveId?: string | null;
      providerReleaseId?: string | null;
    },
    id?: string,
  ): Promise<Deployment> {
    const deploymentId = id ?? newId('deploy');
    const now = options.createdAt ?? isoNow();
    const project = await this.getProject(projectId);
    if (!project) throw new Error('Project not found');
    const deployment: DeploymentDoc = {
      _id: deploymentId,
      id: deploymentId,
      projectId,
      projectName: project.name,
      runtime: project.runtime,
      state: 'QUEUED',
      live: false,
      commit: { sha: options.commitSha, message: options.commitMessage, branch: project.branch, author: options.author },
      trigger: options.trigger,
      createdAt: now,
      durationSeconds: null,
      url: null,
      config: options.config ?? project.config,
      previousLiveId: options.previousLiveId ?? null,
      providerReleaseId: options.providerReleaseId ?? null,
    };
    await this.collection('deployments').insertOne(deployment);
    return {
      id: deployment.id,
      projectId: deployment.projectId,
      projectName: deployment.projectName,
      runtime: deployment.runtime,
      state: deployment.state,
      live: deployment.live,
      commit: deployment.commit,
      trigger: deployment.trigger,
      createdAt: deployment.createdAt,
      durationSeconds: deployment.durationSeconds,
      url: deployment.url,
      config: deployment.config,
      previousLiveId: deployment.previousLiveId,
      providerReleaseId: deployment.providerReleaseId,
    };
  }

  async getDeployment(id: string): Promise<Deployment | undefined> {
    const doc = await this.collection('deployments').findOne({ id });
    if (!doc) return undefined;
    return this.docToDeployment(doc);
  }

  private docToDeployment(doc: DeploymentDoc): Deployment {
    return {
      id: doc.id,
      projectId: doc.projectId,
      projectName: doc.projectName,
      runtime: doc.runtime,
      state: doc.state,
      live: doc.live,
      commit: doc.commit,
      trigger: doc.trigger,
      createdAt: doc.createdAt,
      durationSeconds: doc.durationSeconds,
      url: doc.url,
      config: doc.config,
      previousLiveId: doc.previousLiveId,
      providerReleaseId: doc.providerReleaseId ?? null,
    };
  }

  async deploymentsOfProject(projectId: string): Promise<Deployment[]> {
    const docs = await this.collection('deployments').find({ projectId }).sort({ createdAt: -1 }).toArray();
    return docs.map((d: any) => this.docToDeployment(d));
  }

  async allDeployments(workspaceId: string): Promise<Deployment[]> {
    const projectIds = Array.from(await this.collection('projects').find({ workspaceId }, { projection: { id: 1 } }).toArray()).map((p: any) => p.id);
    const docs = await this.collection('deployments').find({ projectId: { $in: projectIds } }).sort({ createdAt: -1 }).toArray();
    return docs.map((d: any) => this.docToDeployment(d));
  }

  async latestDeployment(projectId: string): Promise<Deployment | undefined> {
    const doc = await this.collection('deployments').findOne({ projectId }, { sort: { createdAt: -1 } });
    if (!doc) return undefined;
    return this.docToDeployment(doc);
  }

  async markLive(projectId: string, deploymentId: string): Promise<void> {
    await this.collection('deployments').updateMany({ projectId }, { $set: { live: false } });
    await this.collection('deployments').updateOne({ id: deploymentId }, { $set: { live: true } });
    await this.collection('projects').updateOne(
      { id: projectId },
      { $set: { liveDeploymentId: deploymentId, state: 'RUNNING' } },
    );
    return;
  }

  async unmarkLive(projectId: string, deploymentId: string): Promise<void> {
    await this.collection('deployments').updateOne(
      { id: deploymentId, projectId },
      { $set: { live: false } },
    );
    await this.collection('projects').updateOne(
      { id: projectId, liveDeploymentId: deploymentId },
      { $set: { liveDeploymentId: null } },
    );
    return;
  }

  async rollbackTo(projectId: string, deploymentId: string): Promise<Deployment | undefined> {
    return this.markLive(projectId, deploymentId).then(() => this.getDeployment(deploymentId));
  }

  async setDeploymentProviderReleaseId(deploymentId: string, releaseId: string): Promise<void> {
    await this.collection('deployments').updateOne(
      { id: deploymentId },
      { $set: { providerReleaseId: releaseId } },
    );
    return;
  }

  async setDeploymentUrl(deploymentId: string, url: string): Promise<void> {
    await this.collection('deployments').updateOne({ id: deploymentId }, { $set: { url } });
    return;
  }

  async setProjectUrl(projectId: string, url: string): Promise<void> {
    await this.collection('projects').updateOne({ id: projectId }, { $set: { url, updatedAt: isoNow() } });
    return;
  }

  async finishDeployment(deploymentId: string, state: DeploymentState): Promise<void> {
    const row = await this.collection('deployments').findOne({ id: deploymentId });
    let durationSeconds: number | null = null;
    if (row?.createdAt) {
      durationSeconds = Math.max(0, Math.round((Date.now() - new Date(row.createdAt).getTime()) / 1000));
    }
    await this.collection('deployments').updateOne({ id: deploymentId }, { $set: { state, durationSeconds } });
    // A project lists the state of its latest deployment. Keep that summary in
    // sync so the dashboard does not show a project as QUEUED after it is live.
    const deployment = await this.collection('deployments').findOne({ id: deploymentId });
    if (!deployment?.projectId) return;
    const latest = await this.collection('deployments').findOne(
      { projectId: deployment.projectId },
      { sort: { createdAt: -1 } },
    );
    if (latest?.id === deploymentId) {
      await this.collection('projects').updateOne(
        { id: deployment.projectId },
        { $set: { state } },
      );
    }
    return;
  }

  async updateDeployment(id: string, updates: { state?: DeploymentState; providerReleaseId?: string | null; projectId?: string; agentUrl?: string | null }): Promise<void> {
    const set: Record<string, any> = {};
    if (updates.state !== undefined) set['state'] = updates.state;
    if (updates.providerReleaseId !== undefined) set['providerReleaseId'] = updates.providerReleaseId;
    if (updates.projectId !== undefined) set['projectId'] = updates.projectId;
    if (updates.agentUrl !== undefined) set['agentUrl'] = updates.agentUrl;
    if (Object.keys(set).length > 0) {
      await this.collection('deployments').updateOne({ id }, { $set: set });
    }
  }

  // ── logs ─────────────────────────────────────────────────────────────────────

  async appendBuildLog(
    deploymentId: string,
    entries: [BuildStepId, 'stdout' | 'stderr', string][],
  ): Promise<void> {
    const existing = await this.collection('buildLogs').findOne({ deploymentId });
    const lines: BuildLogLine[] = existing ? existing.lines : [];
    let n = lines.length;
    for (const [step, stream, text] of entries) {
      lines.push({ n: ++n, at: isoNow(), step, stream, text });
    }
    if (existing) {
      await this.collection('buildLogs').updateOne({ deploymentId }, { $set: { lines } });
    } else {
      await this.collection('buildLogs').insertOne({ _id: newId('buildlog'), deploymentId, lines });
    }
    return;
  }

  async appendRuntimeLog(
    deploymentId: string,
    entries: [RuntimeLogLevel, RuntimeLogSource, string][],
  ): Promise<void> {
    const existing = await this.collection('runtimeLogs').findOne({ deploymentId });
    const lines: RuntimeLogLine[] = existing ? existing.lines : [];
    let n = lines.length;
    for (const [level, source, text] of entries) {
      lines.push({ n: ++n, at: isoNow(), level, source, text });
    }
    if (lines.length > 1000) lines.splice(0, lines.length - 1000);
    if (existing) {
      await this.collection('runtimeLogs').updateOne({ deploymentId }, { $set: { lines } });
    } else {
      await this.collection('runtimeLogs').insertOne({ _id: newId('runtimeLog'), deploymentId, lines });
    }
    return;
  }

  async getBuildLog(
    deploymentId: string,
    after: number,
  ): Promise<{ lines: BuildLogLine[]; end: number }> {
    const doc = await this.collection('buildLogs').findOne({ deploymentId });
    const lines = doc ? doc.lines.filter((l: BuildLogLine) => l.n > after) : [];
    return { lines, end: doc ? doc.lines.length : 0 };
  }

  async getRuntimeLog(
    deploymentId: string,
    after: number,
  ): Promise<{ lines: RuntimeLogLine[]; end: number }> {
    const doc = await this.collection('runtimeLogs').findOne({ deploymentId });
    const lines = doc ? doc.lines.filter((l: RuntimeLogLine) => l.n > after) : [];
    return { lines, end: doc ? doc.lines.length : 0 };
  }

  // ── activity ─────────────────────────────────────────────────────────────────

  async recordActivity(
    actor: User | null,
    type: ActivityType,
    projectName: string,
    projectId: string | null,
    deploymentId: string | null,
    detail: string | null,
  ): Promise<void> {
    const id = newId('activity');
    const at = isoNow();
    const doc: ActivityDoc = {
      _id: id,
      id,
      at,
      type,
      actor: actor ? { name: actor.name } : { name: 'system' },
      workspaceId: null,
      project: projectId ? { id: projectId, name: projectName } : null,
      deployment: null,
      detail,
    };
    await this.collection('activity').insertOne(doc);
    return;
  }

  async activityPage(
    afterCursor: string | null,
    limit: number,
    workspaceId?: string,
  ): Promise<ActivityPage> {
    const filter: Record<string, unknown> = {};
    if (workspaceId) filter.workspaceId = workspaceId;
    const cursor = this.collection('activity').find(filter).sort({ at: -1 });
    const items = await cursor.limit(limit).toArray();
    const nextCursor = items.length > 0 ? items[items.length - 1].id : null;
    return {
      items: items.map((d: any) => ({
        id: d.id,
        at: d.at,
        type: d.type,
        actor: d.actor,
        workspaceId: d.workspaceId,
        project: d.project,
        deployment: d.deployment,
        detail: d.detail,
      })),
      nextCursor,
    };
  }

  async recentActivity(limit: number): Promise<ActivityEvent[]> {
    const page = await this.activityPage(null, limit);
    return page.items;
  }

  // ── traffic / access log ─────────────────────────────────────────────────────

  async appendRequest(
    deployment: Deployment,
    error: boolean,
    city: string,
    status: number,
    latencyMs: number,
    path: string,
  ): Promise<void> {
    const id = newId('req');
    const at = isoNow();
    const doc: RequestDoc = { _id: id, deploymentId: deployment.id, projectId: deployment.projectId, error, city, status, latencyMs, path, at };
    await this.collection('requests').insertOne(doc);
    const count = await this.collection('requests').countDocuments();
    if (count > MAX_REQUEST_LOG) {
      const oldest = await this.collection('requests').find().sort({ at: 1 }).limit(count - MAX_REQUEST_LOG).toArray();
      await this.collection('requests').deleteMany({ _id: { $in: oldest.map((d: any) => d._id) } });
    }
    return;
  }

  async getRequests(): Promise<TrafficPoint[]> {
    const docs = await this.collection('requests').find().sort({ at: -1 }).limit(1000).toArray();
    return docs.map((d: any) => ({ at: d.at, projectId: d.projectId || '', error: d.error, city: d.city, status: d.status, latencyMs: d.latencyMs, path: d.path }));
  }

  async requestsOfProject(projectId: string): Promise<TrafficPoint[]> {
    const docs = await this.collection('requests').find({ deploymentId: projectId }).sort({ at: -1 }).limit(1000).toArray();
    return docs.map((d: any) => ({ at: d.at, projectId, error: d.error, city: d.city, status: d.status, latencyMs: d.latencyMs, path: d.path }));
  }

  async getLiveDeployments(): Promise<Deployment[]> {
    const docs = await this.collection('deployments').find({ live: true }).toArray();
    return docs.map((d: any) => this.docToDeployment(d));
  }

  // ── git ──────────────────────────────────────────────────────────────────────

  async saveNairaCloudConnection(connection: import('./database.js').EncryptedProviderConnection): Promise<void> {
    await this.collection('nairaCloudConnections').updateOne(
      { userId: connection.userId },
      { $set: { ...connection }, $setOnInsert: { _id: connection.userId } },
      { upsert: true },
    );
    return;
  }

  async getNairaCloudConnection(userId: string): Promise<import('./database.js').EncryptedProviderConnection | undefined> {
    const row = await this.collection('nairaCloudConnections').findOne({ userId });
    if (!row) return undefined;
    return { userId: row.userId, ciphertext: row.ciphertext, iv: row.iv, authTag: row.authTag, keyHint: row.keyHint, updatedAt: row.updatedAt };
  }

  async deleteNairaCloudConnection(userId: string): Promise<void> {
    await this.collection('nairaCloudConnections').deleteOne({ userId });
    return;
  }

  async createInfrastructureSshKey(input: Omit<import('./database.js').InfrastructureSshKey, 'id' | 'createdAt'>): Promise<import('./database.js').InfrastructureSshKey> {
    const key = { ...input, id: newId('sshkey'), createdAt: isoNow() };
    await this.collection('infrastructureSshKeys').insertOne({ _id: key.id, ...key });
    return key;
  }

  async listInfrastructureSshKeys(workspaceId: string): Promise<import('./database.js').InfrastructureSshKey[]> {
    const rows = await this.collection('infrastructureSshKeys').find({ workspaceId }).sort({ createdAt: -1 }).toArray();
    return rows.map((row: any) => ({ id: row.id, workspaceId: row.workspaceId, name: row.name, publicKey: row.publicKey, fingerprint: row.fingerprint, createdAt: row.createdAt }));
  }

  async deleteInfrastructureSshKey(workspaceId: string, id: string): Promise<boolean> {
    const result = await this.collection('infrastructureSshKeys').deleteOne({ _id: id, workspaceId });
    return result.deletedCount === 1;
  }

  async createInfrastructureResource(input: Omit<import('./database.js').InfrastructureResource, 'id' | 'createdAt' | 'updatedAt'>): Promise<import('./database.js').InfrastructureResource> {
    const now = isoNow();
    const resource = { ...input, id: newId('infra'), createdAt: now, updatedAt: now };
    await this.collection('infrastructureResources').insertOne({ _id: resource.id, ...resource });
    return resource;
  }

  async listInfrastructureResources(workspaceId: string, kind?: import('./database.js').InfrastructureResourceKind): Promise<import('./database.js').InfrastructureResource[]> {
    const query = kind ? { workspaceId, kind } : { workspaceId };
    const rows = await this.collection('infrastructureResources').find(query).sort({ createdAt: -1 }).toArray();
    return rows.map((row: any) => this.mapInfrastructureResource(row));
  }

  async deleteInfrastructureResource(workspaceId: string, id: string): Promise<boolean> {
    const result = await this.collection('infrastructureResources').deleteOne({ _id: id, workspaceId });
    return result.deletedCount === 1;
  }

  async updateInfrastructureResourceStatus(workspaceId: string, id: string, status: import('./database.js').InfrastructureResourceStatus): Promise<import('./database.js').InfrastructureResource | undefined> {
    const updatedAt = isoNow();
    await this.collection('infrastructureResources').updateOne(
      { _id: id, workspaceId },
      { $set: { status, updatedAt } },
    );
    return this.getInfrastructureResource(workspaceId, id);
  }

  async getInfrastructureResource(workspaceId: string, id: string): Promise<import('./database.js').InfrastructureResource | undefined> {
    const row = await this.collection('infrastructureResources').findOne({ _id: id, workspaceId });
    return row ? this.mapInfrastructureResource(row) : undefined;
  }

  private mapInfrastructureResource(row: any): import('./database.js').InfrastructureResource {
    return { id: row.id ?? row._id, workspaceId: row.workspaceId, kind: row.kind, name: row.name, status: row.status, provider: row.provider, region: row.region ?? null, legacyResourceId: row.legacyResourceId ?? null, cpu: row.cpu ?? null, memoryMb: row.memoryMb ?? null, diskGb: row.diskGb ?? null, createdAt: row.createdAt, updatedAt: row.updatedAt };
  }

  async createInfrastructureTenantMapping(mapping: import('./database.js').InfrastructureTenantMapping): Promise<void> {
    const collection = this.collection('infrastructureTenantMappings');
    const existing = await collection.findOne({ legacyUserId: mapping.legacyUserId });
    if (existing) {
      if (existing.legacyOrganizationId !== mapping.legacyOrganizationId ||
          existing.deplogramUserId !== mapping.deplogramUserId || existing.workspaceId !== mapping.workspaceId) {
        throw new Error('Legacy infrastructure identity is already mapped to a different Deplogram tenant.');
      }
      return;
    }
    await collection.insertOne({ _id: mapping.legacyUserId, ...mapping });
    return;
  }

  async getInfrastructureTenantMapping(legacyUserId: string): Promise<import('./database.js').InfrastructureTenantMapping | undefined> {
    const row = await this.collection('infrastructureTenantMappings').findOne({ legacyUserId });
    if (!row) return undefined;
    return {
      legacyUserId: row.legacyUserId,
      legacyOrganizationId: row.legacyOrganizationId ?? null,
      deplogramUserId: row.deplogramUserId,
      workspaceId: row.workspaceId,
      mappedAt: row.mappedAt,
    };
  }

  async getInfrastructureTenantMappingByLegacyOrganizationId(legacyOrganizationId: string): Promise<import('./database.js').InfrastructureTenantMapping | undefined> {
    const row = await this.collection('infrastructureTenantMappings').findOne({ legacyOrganizationId });
    if (!row) return undefined;
    return {
      legacyUserId: row.legacyUserId,
      legacyOrganizationId: row.legacyOrganizationId ?? null,
      deplogramUserId: row.deplogramUserId,
      workspaceId: row.workspaceId,
      mappedAt: row.mappedAt,
    };
  }

  async createInfrastructureOrganizationMapping(mapping: import('./database.js').InfrastructureOrganizationMapping): Promise<void> {
    const collection = this.collection('infrastructureOrganizationMappings');
    const existing = await collection.findOne({ legacyOrganizationId: mapping.legacyOrganizationId });
    if (existing) {
      if (existing.workspaceId !== mapping.workspaceId) throw new Error('Legacy infrastructure organization is already mapped to another Deplogram workspace.');
      return;
    }
    try {
      await collection.insertOne({ _id: mapping.legacyOrganizationId, ...mapping });
    } catch (error) {
      const raced = await collection.findOne({ legacyOrganizationId: mapping.legacyOrganizationId });
      if (raced?.workspaceId === mapping.workspaceId) return;
      throw error;
    }
    return;
  }

  async getInfrastructureOrganizationMapping(legacyOrganizationId: string): Promise<import('./database.js').InfrastructureOrganizationMapping | undefined> {
    const row = await this.collection('infrastructureOrganizationMappings').findOne({ legacyOrganizationId });
    return row ? { legacyOrganizationId: row.legacyOrganizationId, workspaceId: row.workspaceId, mappedAt: row.mappedAt } : undefined;
  }

  async getInfrastructureOrganizationMappingByWorkspaceId(workspaceId: string): Promise<import('./database.js').InfrastructureOrganizationMapping | undefined> {
    const row = await this.collection('infrastructureOrganizationMappings').findOne({ workspaceId });
    return row ? { legacyOrganizationId: row.legacyOrganizationId, workspaceId: row.workspaceId, mappedAt: row.mappedAt } : undefined;
  }

  async getConnection(userId: string): Promise<GitConnection> {
    const doc = await this.collection('gitConnections').findOne({ userId });
    if (!doc) return { provider: 'github', connected: false, account: null };
    return {
      provider: 'github',
      connected: doc.connected,
      account: doc.account,
      accessToken: doc.accessToken ?? undefined,
    };
  }

  async getRepositories(userId: string, q?: string): Promise<GitRepository[]> {
    const filter: Record<string, unknown> = { userId };
    if (q) filter.fullName = { $regex: q, $options: 'i' };
    const docs = await this.collection('repositories')
      .find(filter)
      .sort({ activityAt: -1, pushedAt: -1, updatedAt: -1, createdAt: -1, fullName: 1 })
      .toArray();
    return docs.map((d: any) => ({
      id: d.id,
      fullName: d.fullName,
      private: d.private,
      defaultBranch: d.defaultBranch,
      updatedAt: d.updatedAt,
      pushedAt: d.pushedAt ?? d.updatedAt,
      createdAt: d.createdAt ?? d.updatedAt,
      projectId: d.projectId ?? null,
    }));
  }

  async getRepositoryArchive(userId: string, repositoryId: string, ref: string): Promise<Buffer> {
    const db = this.db;
    if (!db) throw new NotFoundException('Database not connected.');
    if (!ref || ref.length > 128 || /[\\r\\n]/.test(ref)) {
      throw new BadRequestException('Invalid repository ref.');
    }

    // CodePad repositories ship their inline files directly instead of GitHub.
    if (repositoryId.startsWith('codepad_')) {
      const padName = repositoryId.slice('codepad_'.length);
      const padDoc = await db.collection('pads').findOne({ userId, name: padName });
      if (!padDoc) throw new NotFoundException('CodePad not found.');
      return this.buildCodepadArchive({
        id: padDoc.id,
        name: padDoc.name,
        entry: padDoc.entry,
        files: padDoc.files,
      });
    }

    const repoDoc = await db.collection('repositories').findOne({ id: repositoryId, userId });
    if (!repoDoc?.fullName) throw new NotFoundException('Repository not found.');
    const connection = await db.collection('gitConnections').findOne({ userId });
    const accessToken = connection?.accessToken;
    if (!accessToken) throw new NotFoundException('GitHub access token not found. Please reconnect GitHub.');
    const { owner, repo } = this.parseGitHubRepo(String(repoDoc.fullName));
    const url = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/tarball/${encodeURIComponent(ref)}`;
    const response = await fetch(url, {
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'User-Agent': 'deplogram-backend',
        Accept: 'application/vnd.github+json',
      },
      signal: AbortSignal.timeout(30_000),
      redirect: 'follow',
    });
    if (!response.ok) {
      throw new BadRequestException(`GitHub could not provide the selected source revision (HTTP ${response.status}).`);
    }
    const maximumBytes = 25 * 1024 * 1024;
    const declaredLength = Number(response.headers.get('content-length') ?? 0);
    if (declaredLength > maximumBytes) {
      throw new BadRequestException('Repository source archive exceeds the 25 MiB deployment limit.');
    }
    if (!response.body) throw new BadRequestException('GitHub returned an empty source archive.');
    const reader = response.body.getReader();
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        totalBytes += value.byteLength;
        if (totalBytes > maximumBytes) {
          await reader.cancel();
          throw new BadRequestException('Repository source archive exceeds the 25 MiB deployment limit.');
        }
        chunks.push(Buffer.from(value));
      }
    } finally {
      reader.releaseLock();
    }
    if (!totalBytes) throw new BadRequestException('GitHub returned an empty source archive.');
    return Buffer.concat(chunks, totalBytes);
  }

  private async buildCodepadArchive(padDoc: { id: string; name: string; entry: string; files: { path: string; content: string; updatedAt: string }[] }): Promise<Buffer> {
    const { execSync } = await import('node:child_process');
    const fs = await import('node:fs');
    const path = await import('node:path');
    const { tmpdir } = await import('node:os');

    const dir = fs.mkdtempSync(path.join(tmpdir(), 'codepad-'));
    try {
      for (const file of padDoc.files) {
        const filePath = path.join(dir, file.path);
        const parentDir = path.dirname(filePath);
        fs.mkdirSync(parentDir, { recursive: true });
        fs.writeFileSync(filePath, file.content);
      }
      const archivePath = path.join(dir, 'archive.tar.gz');
      try {
        execSync(`tar -czf "${archivePath}" -C "${dir}" .`, { stdio: 'pipe' });
      } catch (tarError: any) {
        const stderr = tarError.stderr?.toString() || 'unknown tar error';
        throw new Error(`Failed to create archive: ${stderr}`);
      }
      return fs.readFileSync(archivePath);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }

  async getBranches(repositoryId: string): Promise<GitBranch[]> {
    const docs = await this.collection('branches').find({ repositoryId }).toArray();
    return docs.map((d: any) => ({ name: d.name, commit: d.commit }));
  }

  async detect(repositoryId: string, branch: string, rootDirectory = ''): Promise<GitDetection> {
    const empty: GitDetection = { runtime: null, evidence: null, buildCommand: null, startCommand: null, port: null, envExample: [] };
    const db = this.db;
    if (!db) return empty;

    const repoDoc = await db.collection('repositories').findOne({ id: repositoryId });
    if (!repoDoc) throw new NotFoundException('Repository not found.');

    const connDoc = await db.collection('gitConnections').findOne({ userId: repoDoc.userId });
    const accessToken: string | undefined = connDoc?.accessToken;
    if (!accessToken) throw new NotFoundException('GitHub access token not found. Please reconnect your GitHub account.');

    const { owner, repo: repoName } = this.parseGitHubRepo(repoDoc.fullName);
    const branchName = branch || repoDoc.defaultBranch || 'main';
    const files = (await this.fetchGitHubTree(accessToken, owner, repoName, branchName)) ?? [];
    const root = rootDirectory.replace(/^\/+|\/+$/g, '');
    if (root.split('/').some((segment) => segment === '.' || segment === '..' || segment.includes('\\'))) {
      throw new BadRequestException('Invalid project root directory.');
    }
    const prefix = root ? `${root}/` : '';
    const scopedFiles = files
      .filter((file) => !prefix || file.path.startsWith(prefix))
      .map((file) => ({ ...file, path: prefix ? file.path.slice(prefix.length) : file.path }));

    // Fetch package.json content to check for build/start scripts so we don't
    // assume a build step exists when the project has none (e.g. a plain
    // Express app with only a "start" script).
    let pkgJson: any = null;
    const pkgFile = scopedFiles.find((f) => f.type === 'blob' && f.path === 'package.json');
    if (pkgFile) {
      try {
        const packagePath = [root, 'package.json'].filter(Boolean).map((segment) => segment.split('/').map(encodeURIComponent).join('/')).join('/');
        const res = await fetch(`https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repoName)}/contents/${packagePath}?ref=${encodeURIComponent(branchName)}`, {
          headers: { Authorization: `Bearer ${accessToken}`, 'User-Agent': 'deplogram-backend', Accept: 'application/vnd.github+json' },
          signal: AbortSignal.timeout(15000),
        });
        if (res.ok) {
          const json = await res.json();
          if (json && typeof json.content === 'string') {
            pkgJson = JSON.parse(Buffer.from(json.content, 'base64').toString('utf8'));
          }
        }
      } catch {
        // ignore unreadable package.json
      }
    }

    const detection = this.detectRuntime(scopedFiles, pkgJson);

    const envFile = scopedFiles.find((f) => f.type === 'blob' && (f.path === '.env.example' || f.path === '.env.sample' || f.path === '.env.template'));
    if (envFile) {
      try {
        const envPath = [root, envFile.path].filter(Boolean).join('/').split('/').map(encodeURIComponent).join('/');
        const res = await fetch(`https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repoName)}/contents/${envPath}?ref=${encodeURIComponent(branchName)}`, {
          headers: { Authorization: `Bearer ${accessToken}`, 'User-Agent': 'deplogram-backend', Accept: 'application/vnd.github+json' },
          signal: AbortSignal.timeout(15000),
        });
        if (res.ok) {
          const json: any = await res.json();
          if (json && typeof json.content === 'string') {
            const text = Buffer.from(json.content, 'base64').toString('utf8');
            detection.envExample = [...new Set(text.split(/\r?\n/)
              .map((l) => l.trim())
              .filter((l) => l && !l.startsWith('#') && l.includes('='))
              .map((l) => l.split('=')[0].trim())
              .filter(Boolean))];
          }
        }
      } catch {
        // ignore unreadable env files
      }
    }
    return detection;
  }

  private async fetchGitHubTree(token: string, owner: string, repo: string, branch: string): Promise<Array<{ path: string; type: string; size: number }> | null> {
    try {
      const res = await fetch(`https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/trees/${encodeURIComponent(branch)}?recursive=1`, {
        headers: { Authorization: `Bearer ${token}`, 'User-Agent': 'deplogram-backend', Accept: 'application/vnd.github+json' },
        signal: AbortSignal.timeout(15000),
      });
      if (!res.ok) return null;
      const json = await res.json();
      return (json.tree || []).map((t: any) => ({ path: t.path, type: t.type, size: t.size || 0 }));
    } catch {
      return null;
    }
  }

  private async fetchGitHubFileContent(token: string, owner: string, repo: string, filePath: string, branch: string): Promise<string | null> {
    try {
      const res = await fetch(`https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodeURIComponent(filePath)}?ref=${encodeURIComponent(branch)}`, {
        headers: { Authorization: `Bearer ${token}`, 'User-Agent': 'deplogram-backend', Accept: 'application/vnd.github+json' },
        signal: AbortSignal.timeout(15000),
      });
      if (!res.ok) return null;
      const json = await res.json();
      if (json && typeof json.content === 'string') {
        return Buffer.from(json.content, 'base64').toString('utf8');
      }
      return null;
    } catch {
      return null;
    }
  }

  async getDirectoryContents(userId: string, repositoryId: string, path: string = '', branch?: string): Promise<{ name: string; type: 'file' | 'directory'; path: string; size: number }[]> {
    const db = this.db;
    if (!db) throw new NotFoundException('Database not connected.');
    const coll = db.collection('repositories');
    const repoDoc = await coll.findOne({ id: repositoryId, userId });
    if (!repoDoc) throw new NotFoundException('Repository not found.');

    const fullName = repoDoc.fullName || repoDoc.source?.host;
    const parts = fullName.split('/');
    const ownerName = parts[0];
    const repoName = parts[1];

    const connDoc = await db.collection('gitConnections').findOne({ userId });
    if (!connDoc) throw new NotFoundException('GitHub connection not found.');
    const accessToken = connDoc.accessToken;
    if (!accessToken) throw new NotFoundException('GitHub access token not found.');

    const safePath = path.replace(/^\/+|\/+$/g, '');
    if (safePath.split('/').some((segment) => segment === '.' || segment === '..' || segment.includes('\\'))) {
      throw new BadRequestException('Invalid repository directory path.');
    }
    const encodedPath = safePath.split('/').filter(Boolean).map(encodeURIComponent).join('/');
    const selectedBranch = branch || repoDoc.defaultBranch || 'main';
    try {
      const endpoint = `https://api.github.com/repos/${encodeURIComponent(ownerName)}/${encodeURIComponent(repoName)}/contents/${encodedPath}?ref=${encodeURIComponent(selectedBranch)}`;
      const res = await fetch(endpoint, {
        headers: { Authorization: `Bearer ${accessToken}`, 'User-Agent': 'deplogram-backend', Accept: 'application/vnd.github+json' },
        signal: AbortSignal.timeout(15000),
      });
      if (!res.ok) return [];
      const json = await res.json();
      if (!Array.isArray(json)) return [];
      return json.map((item: any) => ({
        path: item.path,
        name: item.name || item.path.split('/').pop() || item.path,
        type: item.type === 'dir' ? 'directory' : 'file',
        size: item.size || 0,
      }));
    } catch {
      return [];
    }
  }

  async setRepositoryRootDirectory(userId: string, repositoryId: string, directoryPath: string): Promise<{ success: true; directoryPath: string }> {
    const db = this.db;
    if (!db) throw new NotFoundException('Database not connected.');
    const normalized = directoryPath.replace(/^\/+|\/+$/g, '');
    if (normalized.split('/').some((segment) => segment === '.' || segment === '..' || segment.includes('\\\\'))) {
      throw new BadRequestException('Invalid project root directory.');
    }
    const result = await db.collection('repositories').updateOne(
      { id: repositoryId, userId },
      { $set: { rootDirectory: normalized } },
    );
    if (!result.matchedCount) throw new NotFoundException('Repository not found.');
    return { success: true, directoryPath: normalized };
  }

  private parseGitHubRepo(fullName: string): { owner: string; repo: string } {
    const parts = fullName.split('/');
    return { owner: parts[0], repo: parts[1] };
  }

  private detectRuntime(files: Array<{ path: string; type: string; size: number }>, pkgJson?: any): GitDetection {
    const paths = files.filter((f) => f.type === 'blob').map((f) => f.path);
    const set = new Set(paths);
    const has = (p: string) => set.has(p);
    const first = (...names: string[]) => names.find((n) => set.has(n)) ?? null;
    const rootFile = (re: RegExp) => paths.find((p) => !p.includes('/') && re.test(p)) ?? null;

    let runtime: string | null = null;
    let evidence: string | null = null;
    let buildCommand: string | null = null;
    let startCommand: string | null = null;
    let port: number | null = null;

    // Read npm scripts from package.json so we don't assume a build step
    // exists for projects that only have a "start" script.
    const pkgScripts: Record<string, string> = pkgJson?.scripts ?? {};
    const hasBuildScript = Boolean(pkgScripts.build);
    const hasStartScript = Boolean(pkgScripts.start);

    // ── Node.js ecosystem ──────────────────────────────────────────────
    if (has('package.json')) {
      const nextConfig = rootFile(/^next\.config\.(js|mjs|cjs|ts)$/);
      const nuxtConfig = rootFile(/^nuxt\.config\.(js|mjs|cjs|ts)$/);
      const viteConfig = rootFile(/^vite\.config\.(js|mjs|cjs|ts)$/);
      const nestConfig = rootFile(/^nest-cli\.json$/);
      const serverTs = rootFile(/^server\.ts$/);
      const serverJs = rootFile(/^server\.js$/);
      const appTs = rootFile(/^app\.ts$/);
      const mainTs = rootFile(/^main\.ts$/);

      if (nextConfig) {
        runtime = 'nextjs';
        evidence = nextConfig;
        buildCommand = hasBuildScript ? 'npm run build' : null;
        startCommand = hasStartScript ? 'npm start' : null;
        port = 3000;
      } else if (nuxtConfig) {
        runtime = 'nuxt';
        evidence = nuxtConfig;
        buildCommand = hasBuildScript ? 'npm run build' : null;
        startCommand = hasStartScript ? 'npm start' : null;
        port = 3000;
      } else if (nestConfig || mainTs) {
        runtime = 'nestjs';
        evidence = nestConfig ?? mainTs;
        buildCommand = hasBuildScript ? 'npm run build' : null;
        startCommand = hasStartScript ? 'npm start' : null;
        port = 3000;
      } else if (serverTs || serverJs || appTs) {
        runtime = 'node';
        evidence = serverTs ?? serverJs ?? appTs;
        buildCommand = hasBuildScript ? 'npm run build' : null;
        startCommand = hasStartScript ? 'npm start' : null;
        port = 3000;
      } else if (viteConfig) {
        runtime = 'vite';
        evidence = viteConfig;
        buildCommand = hasBuildScript ? 'npm run build' : null;
      } else {
        runtime = 'node';
        evidence = 'package.json';
        buildCommand = hasBuildScript ? 'npm run build' : null;
        startCommand = hasStartScript ? 'npm start' : null;
        port = 3000;
      }
    } else {
      const goMod = first('go.mod');
      const pyFile = first('requirements.txt', 'pyproject.toml', 'setup.py');
      const composer = first('composer.json');
      const dockerfile = first('Dockerfile');
      if (goMod) {
        runtime = 'go';
        evidence = goMod;
        buildCommand = 'go build -o app';
        startCommand = './app';
        port = 8080;
      } else if (pyFile) {
        runtime = 'python';
        evidence = pyFile;
        buildCommand = 'pip install -r requirements.txt';
        startCommand = 'uvicorn main:app';
        port = 8000;
      } else if (composer) {
        runtime = 'php';
        evidence = composer;
        buildCommand = 'composer install';
        startCommand = 'php artisan serve';
        port = 8000;
      } else if (dockerfile) {
        runtime = 'docker';
        evidence = dockerfile;
        buildCommand = 'docker build .';
      } else if (has('index.html')) {
        runtime = 'static';
        evidence = 'index.html';
      }
    }

    return { runtime, evidence, buildCommand, startCommand, port, envExample: [] };
  }

  private getFileContentFromTree(files: Array<{ path: string; type: string; size: number }>, fileName: string): string | null {
    return null;
  }

  async connectGit(userId: string): Promise<{ url: string }> {
    const clientId = process.env.GITHUB_CLIENT_ID;
    if (!clientId) throw new Error('GitHub OAuth is not configured: set GITHUB_CLIENT_ID');
    const state = encodeURIComponent(userId);
    const redirectUri = encodeURIComponent(process.env.GITHUB_CALLBACK_URL ?? `${process.env.API_URL ?? 'https://api.deplogram.app'}/v1/git/callback`);
    return {
      url: `https://github.com/login/oauth/authorize?client_id=${clientId}&redirect_uri=${redirectUri}&state=${state}&scope=repo,user`,
    };
  }

  async disconnectGit(userId: string): Promise<void> {
    await this.collection('gitConnections').deleteOne({ userId });
    return;
  }

  async getGitInstallations(userId: string): Promise<{
    id: number;
    account: string;
    type: 'user' | 'organization';
    repositorySelection: 'all' | 'selected';
    repositories: number;
    installedAt: string;
    settingsUrl: string;
  }[]> {
    return [];
  }

  async githubAuthCallback(code: string, state: string): Promise<{ userId: string; account: string }> {
    const clientId = process.env.GITHUB_CLIENT_ID;
    const clientSecret = process.env.GITHUB_CLIENT_SECRET;
    if (!clientId || !clientSecret) {
      throw new Error('GitHub OAuth is not configured: set GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET');
    }
    if (!code) throw new Error('GitHub OAuth callback is missing the authorization code');
    const res = await fetch('https://github.com/login/oauth/access_token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ client_id: clientId, client_secret: clientSecret, code }),
    });
    const json: any = await res.json().catch(() => ({}));
    const accessToken: string | null = json.access_token ?? null;
    if (!accessToken) {
      throw new Error(`GitHub authorization failed: ${json.error_description ?? json.error ?? 'no access token returned'}`);
    }
    const userId = state;
    if (!userId) throw new Error('GitHub OAuth callback is missing the state (user id)');
    const account = await this.fetchGitHubAccount(accessToken);
    await this.collection('gitConnections').updateOne(
      { userId },
      { $set: { connected: true, account, accessToken }, $setOnInsert: { _id: newId('gitconn'), userId } },
      { upsert: true },
    );
    await this.syncRepositories(userId, accessToken);
    return { userId, account };
  }

  private async fetchGitHubAccount(accessToken: string): Promise<string> {
    const res = await fetch('https://api.github.com/user', {
      headers: { Authorization: `Bearer ${accessToken}`, 'User-Agent': 'deplogram-backend' },
    });
    if (!res.ok) throw new Error('Failed to fetch GitHub account');
    const json: any = await res.json();
    if (typeof json.login === 'string') return json.login;
    throw new Error('GitHub account login not found');
  }

  async syncRepositories(userId: string, accessToken: string): Promise<void> {
    type GitHubRepository = {
      id: number;
      full_name: string;
      private: boolean;
      default_branch: string;
      created_at: string;
      updated_at: string;
      pushed_at: string | null;
    };

    // Fetch the complete list before mutating the cache. A failed or partial
    // GitHub response must never wipe the user's previously synced repositories.
    const repos: GitHubRepository[] = [];
    try {
      let page = 1;
      while (true) {
        const res = await fetch(
          `https://api.github.com/user/repos?per_page=100&page=${page}&sort=updated&direction=desc`,
          {
            headers: {
              Authorization: `Bearer ${accessToken}`,
              'User-Agent': 'deplogram-backend',
              Accept: 'application/vnd.github+json',
            },
            signal: AbortSignal.timeout(20_000),
          },
        );
        if (!res.ok) {
          throw new ServiceUnavailableException(
            `GitHub repository sync failed (HTTP ${res.status}). Please retry.`,
          );
        }
        const pageRepos: unknown = await res.json();
        if (!Array.isArray(pageRepos)) {
          throw new ServiceUnavailableException('GitHub returned an invalid repository list.');
        }
        repos.push(...(pageRepos as GitHubRepository[]));
        if ((pageRepos as GitHubRepository[]).length < 100) break;
        page += 1;
      }
    } catch (error) {
      if (error instanceof ServiceUnavailableException) throw error;
      this.logger.error('GitHub repository sync failed', error instanceof Error ? error.stack : String(error));
      throw new ServiceUnavailableException('Could not refresh repositories from GitHub. Your previous repository list was kept.');
    }

    const repoIds = repos.map((repo) => `repo_${userId}_${repo.id}`);
    const existing = await this.collection('repositories').find({ userId }).toArray();
    const staleIds = existing.map((doc: any) => doc.id).filter((id: string) => !repoIds.includes(id));

    for (const repo of repos) {
      const repoId = `repo_${userId}_${repo.id}`;
      await this.collection('repositories').updateOne(
        { _id: repoId },
        {
          $set: {
            id: repoId,
            userId,
            fullName: repo.full_name,
            private: Boolean(repo.private),
            defaultBranch: repo.default_branch,
            updatedAt: repo.updated_at,
            pushedAt: repo.pushed_at ?? repo.updated_at,
            createdAt: repo.created_at ?? repo.updated_at,
            activityAt: new Date(Math.max(
              Date.parse(repo.pushed_at ?? repo.updated_at),
              Date.parse(repo.updated_at),
            )).toISOString(),
          },
          $setOnInsert: { projectId: null },
        },
        { upsert: true },
      );
      await this.syncGitHubBranches(repoId, accessToken, repo.full_name);
    }

    // Remove only repositories GitHub no longer returns (deleted or access revoked).
    // Existing projectId values are intentionally preserved for repositories that remain.
    if (staleIds.length) {
      await this.collection('branches').deleteMany({ repositoryId: { $in: staleIds } });
      await this.collection('repositories').deleteMany({ userId, id: { $in: staleIds } });
    }

    await this.collection('gitConnections').updateOne(
      { userId },
      { $set: { lastSyncedAt: new Date().toISOString() } },
    );
  }

  private async syncGitHubBranches(repoId: string, accessToken: string, fullName: string): Promise<void> {
    const [owner, name] = fullName.split('/');
    try {
      const res = await fetch(`https://api.github.com/repos/${owner}/${name}/branches?per_page=100`, {
        headers: { Authorization: `Bearer ${accessToken}`, 'User-Agent': 'deplogram-backend', Accept: 'application/vnd.github+json' },
      });
      if (!res.ok) return;
      const branches = await res.json();
      if (!Array.isArray(branches)) return;
      await this.collection('branches').deleteMany({ repositoryId: repoId });
      for (const b of branches) {
        await this.collection('branches').insertOne({
          _id: newId('branch'),
          repositoryId: repoId,
          name: b.name,
          commit: { sha: b.commit?.sha ?? '', message: b.commit?.message ?? '' },
        } as any);
      }
    } catch {
      // ignore
    }
  }

  // ── CodePad ──────────────────────────────────────────────────────────────────

  async listPads(userId: string): Promise<CodePadSummary[]> {
    const docs = await this.collection('pads').find({ userId }).toArray();
    return docs.map((d: any) => ({ id: d.id, name: d.name, runtime: d.runtime, fileCount: d.files.length, paths: d.files.map((f: any) => f.path), updatedAt: d.updatedAt, projectId: d.projectId }));
  }

  async getPad(id: string): Promise<CodePad | undefined> {
    const doc = await this.collection('pads').findOne({ id });
    if (!doc) return undefined;
    return { id: doc.id, name: doc.name, runtime: doc.runtime, entry: doc.entry, projectId: doc.projectId, updatedAt: doc.updatedAt, files: doc.files };
  }

  async createPad(userId: string, name: string, template: string): Promise<CodePad> {
    const id = newId('pad');
    const now = isoNow();
    const pad: PadDoc = {
      _id: id,
      id,
      userId,
      name,
      runtime: template,
      entry: 'index.html',
      projectId: null,
      updatedAt: now,
      files: [{ path: 'index.html', content: '<h1>Hello</h1>', updatedAt: now }],
    };
    await this.collection('pads').insertOne(pad);
    return { id: pad.id, name: pad.name, runtime: pad.runtime, entry: pad.entry, projectId: pad.projectId, updatedAt: pad.updatedAt, files: pad.files };
  }

  async updatePad(id: string, name: string): Promise<CodePad | undefined> {
    await this.collection('pads').updateOne({ id }, { $set: { name, updatedAt: isoNow() } });
    const doc = await this.collection('pads').findOne({ id });
    if (!doc) return undefined;
    return { id: doc.id, name: doc.name, runtime: doc.runtime, entry: doc.entry, projectId: doc.projectId, updatedAt: doc.updatedAt, files: doc.files };
  }

  async deletePad(id: string): Promise<boolean> {
    const res = await this.collection('pads').deleteOne({ id });
    return res.deletedCount > 0;
  }

  async savePadFile(id: string, path: string, content: string): Promise<CodePadFile | undefined> {
    const pad = await this.collection('pads').findOne({ id });
    if (!pad) return undefined;
    const files = pad.files.map((f: any) => (f.path === path ? { path, content, updatedAt: isoNow() } : f));
    if (!files.some((f: any) => f.path === path)) files.push({ path, content, updatedAt: isoNow() });
    await this.collection('pads').updateOne({ id }, { $set: { files, updatedAt: isoNow() } });
    return { path, content, updatedAt: isoNow() };
  }

  async renamePadFile(id: string, from: string, to: string): Promise<CodePad | 'exists' | undefined> {
    const pad = await this.collection('pads').findOne({ id });
    if (!pad) return undefined;
    if (pad.files.some((f: any) => f.path === to)) return 'exists';
    const files = pad.files.map((f: any) => (f.path === from ? { ...f, path: to } : f));
    await this.collection('pads').updateOne({ id }, { $set: { files, updatedAt: isoNow() } });
    const updated = await this.collection('pads').findOne({ id });
    if (!updated) return undefined;
    return { id: updated.id, name: updated.name, runtime: updated.runtime, entry: updated.entry, projectId: updated.projectId, updatedAt: updated.updatedAt, files: updated.files };
  }

  async deletePadFile(id: string, path: string): Promise<CodePad | undefined> {
    const pad = await this.collection('pads').findOne({ id });
    if (!pad) return undefined;
    const files = pad.files.filter((f: any) => f.path !== path);
    await this.collection('pads').updateOne({ id }, { $set: { files, updatedAt: isoNow() } });
    const updated = await this.collection('pads').findOne({ id });
    if (!updated) return undefined;
    return { id: updated.id, name: updated.name, runtime: updated.runtime, entry: updated.entry, projectId: updated.projectId, updatedAt: updated.updatedAt, files: updated.files };
  }

  async startPadRun(id: string): Promise<string | undefined> {
    return undefined;
  }

  async getRunLogs(
    id: string,
    after: number,
  ): Promise<{ lines: { n: number; at: string; text: string; stream: 'stdout' | 'stderr' }[]; done: boolean; exitCode: number | null } | undefined> {
    return undefined;
  }

  async deployPad(
    id: string,
  ): Promise<{ project: ProjectSummary; deployment: Deployment } | undefined> {
    const padDoc = await this.collection('pads').findOne({ id });
    if (!padDoc) return undefined;

    // A pad's template runtime can disagree with the files it actually holds
    // (for example a "node" pad whose only file is index.html). Deploy what is
    // actually there so an HTML pad becomes a static site instead of trying to
    // run `node index.html`.
    const padFiles: { path: string }[] = Array.isArray(padDoc.files) ? padDoc.files : [];
    const hasServerEntry = padFiles.some((file) => {
      const path = String(file.path);
      return /\.(?:m?[jt]s|py|go|php)$/i.test(path) && !/\.d\.ts$/i.test(path);
    });
    const firstHtml = padFiles.find((file) => /\.html?$/i.test(String(file.path)))?.path;
    const runtime: 'static' | 'node' | 'python' =
      padDoc.runtime !== 'static' && padFiles.length > 0 && !hasServerEntry
        ? 'static'
        : (padDoc.runtime as 'static' | 'node' | 'python');
    const entry = runtime === 'static'
      ? String(firstHtml ?? padDoc.entry ?? 'index.html')
      : String(padDoc.entry);
    const config = runtime === 'static'
      ? {
          installCommand: null,
          buildCommand: null,
          // CodePad archives put their files at the archive root.
          outputDirectory: '.',
          startCommand: null,
          port: null,
          rootDirectory: null,
        }
      : {
          installCommand: runtime === 'node' ? 'npm install' : null,
          buildCommand: null,
          outputDirectory: null,
          startCommand: runtime === 'node' ? `node ${entry}` : `python ${entry}`,
          port: runtime === 'node' ? 3000 : 8000,
          rootDirectory: null,
        };

    // Pad already deployed to a project — create a new deployment for it.
    if (padDoc.projectId) {
      let project = await this.getProject(padDoc.projectId);
      if (!project) return undefined;
      // Reconcile an older project that was created from the pad's template
      // runtime before the actual files were understood (e.g. node + .html).
      if (project.runtime !== runtime) {
        await this.collection('projects').updateOne(
          { id: project.id },
          {
            $set: {
              runtime,
              'config.installCommand': config.installCommand,
              'config.buildCommand': config.buildCommand,
              'config.outputDirectory': config.outputDirectory,
              'config.startCommand': config.startCommand,
              'config.port': config.port,
              'config.rootDirectory': config.rootDirectory,
              updatedAt: isoNow(),
            },
          },
        );
        project = (await this.getProject(project.id)) ?? project;
      }
      await this.collection('pads').updateOne({ id }, { $set: { runtime, entry } });
      const latest = await this.latestDeployment(padDoc.projectId);
      if (!latest) return undefined;
      const deployment = await this.createDeployment(padDoc.projectId, {
        trigger: 'manual',
        commitSha: Math.random().toString(16).slice(2, 9),
        commitMessage: 'Deployed from CodePad',
        author: { name: 'You', avatarUrl: null },
      });
      return { project: this.summarizePadProject(project, deployment), deployment };
    }

    // First deploy — create a project backed by a synthetic codepad repository.
    const repoId = `codepad_${padDoc.name}`;
    await this.collection('repositories').updateOne(
      { id: repoId, userId: padDoc.userId },
      { $setOnInsert: {
        _id: repoId,
        id: repoId,
        userId: padDoc.userId,
        fullName: `codepad/${padDoc.name}`,
        private: true,
        defaultBranch: 'codepad',
        updatedAt: isoNow(),
        pushedAt: isoNow(),
        createdAt: isoNow(),
        projectId: null,
      }},
      { upsert: true }
    );
    const project = await this.createProject(
      padDoc.userId,
      {
        name: padDoc.name,
        repositoryId: repoId,
        branch: 'codepad',
        runtime,
        config,
        env: [],
      },
      newId('proj'),
    );
    const deployment = await this.createDeployment(project.id, {
      trigger: 'manual',
      commitSha: Math.random().toString(16).slice(2, 9),
      commitMessage: 'Deployed from CodePad',
      author: { name: 'You', avatarUrl: null },
    });
    await this.collection('pads').updateOne({ id }, { $set: { projectId: project.id, runtime, entry } });
    return {
      project: this.summarizePadProject(project, deployment),
      deployment,
    };
  }

  private summarizePadProject(project: Project, latest: Deployment): ProjectSummary {
    const state: DeploymentState = latest.state;
    return {
      id: project.id,
      name: project.name,
      runtime: project.runtime,
      state,
      url: state === 'RUNNING' ? project.url : null,
      repository: project.repository,
      branch: project.branch,
      target: project.target ?? null,
      updatedAt: project.updatedAt,
      latest: {
        id: latest.id,
        state: latest.state,
        live: latest.live,
        sha: latest.commit.sha,
        message: latest.commit.message,
        createdAt: latest.createdAt,
      },
      recent: [latest.state],
    };
  }

  // ── storage ──────────────────────────────────────────────────────────────────

  async getStorageList(
    path: string,
  ): Promise<{ path: string; items: StorageItem[]; public: boolean; publicFrom: string | null } | undefined> {
    const all = (await this.collection('storageItems').find().toArray()) as StorageDoc[];
    const exists = path === '' || all.some((item) => item.path === path && item.kind === 'folder');
    if (!exists) return undefined;
    const items = all
      .filter((item) => this.storageParentOf(item.path) === path)
      .map((item) => this.storageView(item, all));
    const publicFrom = this.storagePublicFrom(path, all);
    return { path, items, public: publicFrom != null, publicFrom };
  }

  async searchStorage(q: string): Promise<StorageItem[]> {
    const needle = q.toLowerCase();
    const all = (await this.collection('storageItems').find().toArray()) as StorageDoc[];
    return all
      .filter((item) => item.name.toLowerCase().includes(needle))
      .slice(0, 50)
      .map((item) => this.storageView(item, all));
  }

  async getStorageFolders(): Promise<string[]> {
    const docs = (await this.collection('storageItems').find({ kind: 'folder' }).toArray()) as StorageDoc[];
    return docs.map((item) => item.path).sort();
  }

  async createStorageFolder(
    path: string,
  ): Promise<StorageItem | 'exists' | 'no-parent'> {
    const items = this.collection('storageItems');
    const existing = await items.findOne({ path });
    if (existing) return 'exists';
    const parent = this.storageParentOf(path);
    if (parent && !(await items.findOne({ path: parent, kind: 'folder' }))) return 'no-parent';
    const now = isoNow();
    const folder: StorageDoc = {
      _id: path,
      path,
      kind: 'folder',
      name: path.split('/').pop()!,
      size: 0,
      contentType: null,
      items: 0,
      createdAt: now,
      updatedAt: now,
      thumbnailUrl: null,
      public: false,
      publicUrl: null,
    };
    await items.insertOne(folder);
    return this.storageView(folder, [folder]);
  }

  async completeStorageUpload(
    token: string,
    bytes: ArrayBuffer | null,
  ): Promise<StorageItem | undefined> {
    const link = (await this.collection('storageLinks').findOne({ token })) as StorageLinkDoc | null;
    if (!link) return undefined;
    await this.collection('storageLinks').deleteOne({ token });
    return this.addStorageFile(link.path, link.size, link.contentType, bytes);
  }

  async createStorageUpload(
    path: string,
    size: number,
    contentType: string,
  ): Promise<{ uploadUrl: string } | undefined> {
    const used = await this.storageUsedBytes();
    if (used + size > 256 * 1024 * 1024) return undefined;
    const token = newId('upt');
    await this.collection('storageLinks').insertOne({ _id: token, token, path, size, contentType });
    return { uploadUrl: `/v1/storage/uploads/${token}` };
  }

  async renameStorageItem(
    path: string,
    name: string,
    makePublic?: boolean,
  ): Promise<StorageItem | null | 'exists' | 'missing'> {
    const items = this.collection('storageItems');
    if (makePublic !== undefined) {
      const item = (await items.findOne({ path, kind: 'folder' })) as StorageDoc | null;
      if (!item) return null;
      const updatedAt = isoNow();
      await items.updateOne({ path }, { $set: { public: makePublic, updatedAt } });
      const all = (await items.find().toArray()) as StorageDoc[];
      const updated = all.find((entry) => entry.path === path)!;
      return this.storageView(updated, all);
    }
    if (!name) return 'missing';
    const item = (await items.findOne({ path })) as StorageDoc | null;
    if (!item) return 'missing';
    const parent = this.storageParentOf(path);
    const to = parent ? `${parent}/${name}` : name;
    if (to !== path && (await items.findOne({ path: to }))) return 'exists';
    await this.storageRelocate(path, to);
    const all = (await items.find().toArray()) as StorageDoc[];
    const updated = all.find((entry) => entry.path === to);
    return updated ? this.storageView(updated, all) : 'missing';
  }

  async moveStorageItems(paths: string[], to: string): Promise<number | 'bad-target'> {
    const items = this.collection('storageItems');
    const target = to === '' || (await items.findOne({ path: to, kind: 'folder' }));
    if (!target) return 'bad-target';
    if (paths.some((p) => to === p || to.startsWith(`${p}/`))) return 'bad-target';
    let moved = 0;
    for (const path of paths) {
      const item = (await items.findOne({ path })) as StorageDoc | null;
      if (!item) continue;
      if (this.storageParentOf(path) === to) continue;
      const all = (await items.find().toArray()) as StorageDoc[];
      const taken = new Set(
        all.filter((entry) => this.storageParentOf(entry.path) === to).map((entry) => entry.name),
      );
      let itemName = item.name;
      for (let n = 1; taken.has(itemName); n += 1) itemName = `${item.name} (${n})`;
      await this.storageRelocate(path, to ? `${to}/${itemName}` : itemName);
      moved += 1;
    }
    return moved;
  }

  async deleteStorageItems(paths: string[]): Promise<{ deleted: number; freed: number }> {
    const items = this.collection('storageItems');
    const all = (await items.find().toArray()) as StorageDoc[];
    let freed = 0;
    let deleted = 0;
    const remove = new Set<string>();
    for (const path of paths) {
      for (const item of all) {
        if (item.path === path || item.path.startsWith(`${path}/`)) {
          if (item.kind === 'file') freed += item.size;
          remove.add(item.path);
          if (item.path === path) deleted += 1;
        }
      }
    }
    if (remove.size > 0) {
      const list = [...remove];
      await items.deleteMany({ path: { $in: list } });
      await this.collection('storageContents').deleteMany({ path: { $in: list } });
    }
    return { deleted, freed };
  }

  async previewStorage(
    path: string,
  ): Promise<{ url: string | null; text: string | null; truncated: boolean } | undefined> {
    const item = (await this.collection('storageItems').findOne({ path, kind: 'file' })) as StorageDoc | null;
    if (!item) return undefined;
    const content = (await this.collection('storageContents').findOne({ path })) as StorageContentDoc | null;
    const isTextLike = this.storageItemIsTextLike({ name: item.name, contentType: item.contentType });
    if (isTextLike) {
      const text = content?.text ?? null;
      const limit = 200_000;
      return {
        url: null,
        text: text && text.length > limit ? text.slice(0, limit) : text,
        truncated: Boolean(text && text.length > limit),
      };
    }
    const buffer = toBuffer(content?.bytes);
    let url: string | null = content?.url ?? item.publicUrl ?? null;
    if (!url && buffer && buffer.byteLength <= 8 * 1024 * 1024) {
      url = `data:${item.contentType || 'application/octet-stream'};base64,${buffer.toString('base64')}`;
    }
    return { url, text: null, truncated: false };
  }

  async createStorageLink(
    path: string,
    expiresIn: '1h' | '1d' | '7d',
  ): Promise<{ url: string; expiresAt: string } | undefined> {
    if (!(await this.collection('storageItems').findOne({ path }))) return undefined;
    const ms = { '1h': 3_600_000, '1d': 86_400_000, '7d': 7 * 86_400_000 }[expiresIn];
    const token = newId('lnk');
    const url = `https://files.dpl.app/${encodeURI(path)}?token=${token}`;
    await this.collection('storageLinks').insertOne({ _id: token, token, path, size: 0, contentType: 'application/octet-stream' });
    return { url, expiresAt: new Date(Date.now() + ms).toISOString() };
  }

  async downloadStorage(
    path: string,
  ): Promise<{ bytes: Buffer | null; contentType: string | null; name: string | null } | undefined> {
    let item = (await this.collection('storageItems').findOne({ path, kind: 'file' })) as StorageDoc | null;
    if (!item) {
      // Case-insensitive fallback: filenames may differ in case from what was requested.
      item = (await this.collection('storageItems').findOne({
        path: { $regex: new RegExp(`^${path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') },
        kind: 'file',
      })) as StorageDoc | null;
      if (!item) return undefined;
    }
    const content = (await this.collection('storageContents').findOne({ path: item.path })) as StorageContentDoc | null;
    const bytes = toBuffer(content?.bytes);
    return {
      bytes: bytes ?? null,
      contentType: item.contentType ?? null,
      name: item.name,
    };
  }

  private storageParentOf(path: string): string {
    return path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
  }

  private storagePublicFrom(path: string, all: StorageDoc[]): string | null {
    const byPath = new Map(all.map((item) => [item.path, item]));
    for (let current = path; current; current = this.storageParentOf(current)) {
      const item = byPath.get(current);
      if (item?.kind === 'folder' && item.public) return current;
    }
    return null;
  }

  private storageView(item: StorageDoc, all: StorageDoc[]): StorageItem {
    const publicFrom = this.storagePublicFrom(item.path, all);
    const isPublic = publicFrom != null;
    if (item.kind === 'file') {
      return {
        kind: 'file',
        name: item.name,
        path: item.path,
        size: item.size,
        contentType: item.contentType ?? null,
        items: null,
        createdAt: item.createdAt,
        updatedAt: item.updatedAt,
        thumbnailUrl: item.thumbnailUrl ?? null,
        public: isPublic,
        publicUrl: isPublic ? `https://files.dpl.app/${encodeURI(item.path)}` : null,
      };
    }
    const prefix = `${item.path}/`;
    let size = 0;
    let children = 0;
    for (const other of all) {
      if (!other.path.startsWith(prefix)) continue;
      if (other.kind === 'file') size += other.size;
      if (this.storageParentOf(other.path) === item.path) children += 1;
    }
    return {
      kind: 'folder',
      name: item.name,
      path: item.path,
      size,
      contentType: null,
      items: children,
      createdAt: item.createdAt,
      updatedAt: item.updatedAt,
      thumbnailUrl: null,
      public: isPublic,
      publicUrl: null,
    };
  }

  private storageItemIsTextLike(item: { name: string; contentType: string | null }): boolean {
    const type = item.contentType ?? '';
    const ext = item.name.split('.').pop()?.toLowerCase() ?? '';
    return (
      type.startsWith('text/') ||
      /json|xml|javascript|yaml/.test(type) ||
      ['md', 'txt', 'csv', 'json', 'js', 'ts', 'py', 'html', 'css', 'sql', 'yml', 'yaml', 'env'].includes(ext)
    );
  }

  private async storageUsedBytes(): Promise<number> {
    const docs = (await this.collection('storageItems').find({ kind: 'file' }).toArray()) as StorageDoc[];
    return docs.reduce((sum, item) => sum + item.size, 0);
  }

  private async addStorageFile(
    path: string,
    size: number,
    contentType: string,
    bytes: ArrayBuffer | null,
  ): Promise<StorageItem> {
    const items = this.collection('storageItems');
    const all = (await items.find().toArray()) as StorageDoc[];
    const parent = this.storageParentOf(path);
    const taken = new Set(
      all.filter((item) => this.storageParentOf(item.path) === parent).map((item) => item.name),
    );
    let name = path.split('/').pop() || 'file';
    if (taken.has(name)) {
      const dot = name.lastIndexOf('.');
      const [base, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
      let n = 1;
      while (taken.has(`${base} (${n})${ext}`)) n += 1;
      name = `${base} (${n})${ext}`;
    }
    const full = parent ? `${parent}/${name}` : name;
    const now = isoNow();
    const buffer = bytes ? Buffer.from(bytes) : null;
    const text =
      this.storageItemIsTextLike({ name, contentType }) && buffer && buffer.byteLength < 2_000_000
        ? buffer.toString('utf8')
        : null;
    const file: StorageDoc = {
      _id: full,
      path: full,
      kind: 'file',
      name,
      size,
      contentType,
      items: null,
      createdAt: now,
      updatedAt: now,
      thumbnailUrl: null,
      public: false,
      publicUrl: null,
    };
    await items.insertOne(file);
    await this.collection('storageContents').insertOne({ _id: full, path: full, bytes: buffer, text, url: null });
    return this.storageView(file, [...all, file]);
  }

  private async storageRelocate(from: string, to: string): Promise<void> {
    const items = this.collection('storageItems');
    const all = (await items.find().toArray()) as StorageDoc[];
    const affected = all.filter((item) => item.path === from || item.path.startsWith(`${from}/`));
    for (const item of affected) {
      const next = to + item.path.slice(from.length);
      await items.deleteOne({ _id: item._id });
      await items.insertOne({
        ...item,
        _id: next,
        path: next,
        name: next.split('/').pop()!,
        updatedAt: isoNow(),
      });
      const content = (await this.collection('storageContents').findOne({ path: item.path })) as StorageContentDoc | null;
      if (content) {
        await this.collection('storageContents').deleteOne({ _id: content._id });
        await this.collection('storageContents').insertOne({ ...content, _id: next, path: next });
      }
    }
  }

  // ── webhooks ─────────────────────────────────────────────────────────────────

  async getWebhookEndpoint(workspaceId: string): Promise<WebhookEndpoint | null> {
    return null;
  }

  async rotateWebhookEndpoint(workspaceId: string): Promise<WebhookEndpoint> {
    const url = `https://deplogram.app/v1/webhooks/${newId('wh')}`;
    return { url, createdAt: isoNow() };
  }

  async listWebhookRequests(workspaceId: string): Promise<WebhookRequest[]> {
    return [];
  }

  async clearWebhookRequests(workspaceId: string): Promise<void> {
    return;
  }

  async captureWebhookRequest(
    workspaceId: string,
    request: Omit<WebhookRequest, 'id' | 'receivedAt'>,
  ): Promise<WebhookRequest> {
    const id = newId('whreq');
    const receivedAt = isoNow();
    const doc: WebhookRequestDoc = {
      _id: id,
      id,
      method: request.method,
      path: request.path,
      query: request.query,
      headers: request.headers,
      body: request.body,
      contentType: request.contentType,
      size: request.size,
      ip: request.ip,
      receivedAt,
    };
    await this.collection('webhookRequests').insertOne(doc as any);
    return { id, method: request.method, path: request.path, query: request.query, headers: request.headers, body: request.body, contentType: request.contentType, size: request.size, ip: request.ip, receivedAt };
  }

  async getWebhookRequest(id: string): Promise<WebhookRequest | undefined> {
    return undefined;
  }

  // ── APIs ─────────────────────────────────────────────────────────────────────

  async listApiKeys(userId: string): Promise<ApiKey[]> {
    const docs = await this.collection('apiKeys').find({ createdBy: userId }).toArray();
    return docs.map((d: any) => ({ id: d.id, name: d.name, prefix: d.prefix, mode: d.mode, access: d.access, createdAt: d.createdAt, lastUsedAt: d.lastUsedAt, createdBy: d.createdBy }));
  }

  async createApiKey(userId: string, input: NewApiKey): Promise<CreatedApiKey> {
    const id = newId('apikey');
    const prefix = 'dpk_live_' + Math.random().toString(36).slice(2, 10);
    const secret = prefix + '_' + Math.random().toString(36).slice(2, 20);
    const now = isoNow();
    const doc: ApiKeyDoc = {
      _id: id,
      id,
      name: input.name,
      prefix,
      mode: input.mode,
      access: input.access,
      createdAt: now,
      lastUsedAt: null,
      createdBy: userId,
      secret,
    };
    await this.collection('apiKeys').insertOne(doc);
    return { id, name: input.name, prefix, mode: input.mode, access: input.access, createdAt: now, lastUsedAt: null, createdBy: userId, secret };
  }

  async revokeApiKey(id: string): Promise<boolean> {
    const res = await this.collection('apiKeys').deleteOne({ id });
    return res.deletedCount > 0;
  }

  async getApiUsage(): Promise<ApiUsage> {
    return { period: { start: isoNow(), end: isoNow() }, apis: [] };
  }

  async listApiRequests(api?: ApiId): Promise<ApiRequest[]> {
    const filter: Record<string, unknown> = {};
    if (api) filter.api = api;
    const docs = await this.collection('apiRequests').find(filter).sort({ at: -1 }).limit(100).toArray();
    return docs.map((d: any) => ({ id: d.id, api: d.api, method: d.method, path: d.path, status: d.status, durationMs: d.durationMs, keyPrefix: d.keyPrefix, mode: d.mode, at: d.at }));
  }

  async tryApi(
    request: { method: 'GET' | 'POST'; path: string; body?: Record<string, unknown> },
  ): Promise<{ status: number; durationMs: number; body: unknown }> {
    return { status: 200, durationMs: 0, body: { ok: true } };
  }
}
