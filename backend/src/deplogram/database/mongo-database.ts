import { shellQuote } from '../codepad/pad-workdir.js';
import { githubCallbackUrl } from '../git/github-oauth.js';
import { createHash, randomBytes as secureRandomBytes } from 'node:crypto';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
/**
 * MongoDB implementation of the `Database` abstraction.
 *
 * Used when `MONGODB_URI` is set. Each entity type is stored in its own
 * collection. Sessions are JWTs stored as server-side session rows
 * (revocable, listed per user). MongoDB connection errors are fatal; the API
 * never falls back to a process-local store that would lose sessions on a cold start.
 */

import { Injectable, Logger, BadGatewayException, BadRequestException, ConflictException, NotFoundException, ServiceUnavailableException, UnprocessableEntityException } from '@nestjs/common';
import { Binary, MongoClient, MongoServerError, type ClientSession, type Db } from 'mongodb';
import * as bcrypt from 'bcryptjs';
import jwt, { type JwtPayload } from 'jsonwebtoken';

import { Database, type AuthResult, type SessionInfo } from './database.js';
import { MONGO_SCHEMA } from './mongo-schema.js';
import { deploymentPageFilter, deploymentPageSort, type DeploymentPageOptions } from './deployment-query.js';
import { objectStorageLimitBytes } from '../plans/plans.service.js';
import { NairaCloudControlPlaneClient } from '../infrastructure/nairacloud-control-plane.client.js';
import type { CodePad, CodePadFile, CodePadMetrics, CodePadRunLogLine, CodePadSummary, DeployPadResult } from './database.js';
import { detectGitHubRuntime, detectRuntime, emptyDetection, normalizeRootDirectory } from '../git/runtime-detection.js';
import type { DetectableFile } from '../git/runtime-detection.js';
import {
  AccountPreferences,
  AccountPreferenceMessage,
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
  GitDirectoryEntry,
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
  lastActiveAt: string;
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
  lastActiveAt: string;
  clusterClosedAt: string | null;
  dormantWarningSentAt: string | null;
  dormantWarning2SentAt: string | null;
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
  providerReleaseId?: string | null;
  url: string | null;
  config: DeploymentConfigSnapshot;
  previousLiveId: string | null;
}

interface GitRepositoryDoc {
  _id: any;
  id: string;
  userId: string;
  fullName: string;
  private: boolean;
  defaultBranch: string;
  updatedAt: string;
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
  responseBytes?: number;
  recordedAt?: Date;
  _id: any;
  deploymentId: string;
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

interface RunDoc {
  _id: any;
  id: string;
  padId: string;
  status: 'running' | 'done' | 'error';
  exitCode: number | null;
  lines: CodePadRunLogLine[];
  n: number;
  startedAt: string;
  finishedAt: string | null;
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
  workspaceId: string;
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
const MAX_SOURCE_ARCHIVE_BYTES = 25 * 1024 * 1024;
const execFileAsync = promisify(execFile);

function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

@Injectable()
export class MongoDatabase implements Database {
  private readonly logger = new Logger(MongoDatabase.name);
  private client: MongoClient | null = null;
  private db: Db | null = null;
  private connected = false;
  private readonly controlPlane: NairaCloudControlPlaneClient;

  constructor(controlPlane: NairaCloudControlPlaneClient) {
    this.controlPlane = controlPlane;
  }

  private collection(name: string): any {
    if (!this.db) throw new Error('Mongo not connected');
    return this.db.collection(name);
  }

  getCollection(name: string): any {
    return this.collection(name);
  }

  async connect(): Promise<void> {
    const uri = process.env.MONGODB_URI;
    if (!uri) throw new Error('MONGODB_URI not set');
    const timeout = new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error('Mongo connection timeout')), 8000)
    );
    this.client = await Promise.race([MongoClient.connect(uri), timeout]);
    this.db = this.client.db();
    for (const [collectionName, indexes] of Object.entries(MONGO_SCHEMA)) {
      try {
        await this.collection(collectionName).createIndexes(
          indexes.map(({ keys, options }) => ({ key: keys, ...options })),
        );
      } catch {
        // Indexes may already exist with different names — that's fine, they still serve queries.
      }
    }
    this.connected = true;
    this.logger.log('Connected to MongoDB');
  }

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
      lastActiveAt: now,
    };
    await this.collection('users').insertOne(user);
    await this.ensurePersonalWorkspace(id, id, now);

    // Welcome message: warn when no compute is available system-wide
    const runningNodes = await this.collection('infrastructureResources')
      .find({ kind: 'node', status: 'running' })
      .toArray();
    if (runningNodes.length === 0) {
      await this.addUserMessage(id, {
        text: "No compute is available yet. Your deployments will be queued until a compute node is provisioned.",
        type: 'warning',
      });
    }

    const viewer: Viewer = { id, name: input.name.trim(), email, image: null };
    return this.createSessionAuth(id, input.name.trim(), email, null);
  }

  async signIn(email: string, password: string): Promise<Viewer> {
    const row = await this.findUserRowByEmail(email);
    if (!row || !(await this.verifyPassword(password, row.passwordHash))) {
      throw new Error('Invalid email or password');
    }
    return { id: row.id, name: row.name, email: row.email, image: row.image ?? null };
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
      lastActiveAt: now,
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
    const workspaceId = await this.collection('workspaceOfUser').findOne({ userId })?.workspaceId;
    await this.collection('users').deleteOne({ id: userId });
    await this.collection('sessions').deleteMany({ userId });
    await this.collection('nairaCloudConnections').deleteOne({ userId });
    await this.collection('codepadDeploySources').deleteMany({ userId });
    if (workspaceId) {
      await this.collection('workspaces').deleteOne({ id: workspaceId.id });
      await this.collection('projects').deleteMany({ workspaceId: workspaceId.id });
    }
    return;
  }

  async preferencesOf(userId: string): Promise<AccountPreferences> {
    let doc = await this.collection('preferences').findOne({ userId });
    if (!doc) {
      const prefs: AccountPreferences = {
        defaultRuntime: 'nextjs',
        deploymentEmails: true,
        productUpdates: true,
        messages: [],
      };
      await this.collection('preferences').insertOne({ _id: newId('pref'), userId, ...prefs } as any);
      return prefs;
    }
    return {
      defaultRuntime: doc.defaultRuntime,
      deploymentEmails: doc.deploymentEmails,
      productUpdates: doc.productUpdates,
      messages: doc.messages ?? [],
    };
  }

  async getUserMessages(userId: string): Promise<AccountPreferenceMessage[]> {
    const prefs = await this.preferencesOf(userId);
    return prefs.messages;
  }

  async addUserMessage(userId: string, message: Omit<AccountPreferenceMessage, 'id' | 'createdAt'>): Promise<void> {
    const prefs = await this.collection('preferences').findOne({ userId });
    const newMessage: AccountPreferenceMessage = {
      id: newId('msg'),
      ...message,
      createdAt: isoNow(),
    };
    const messages = [...(prefs?.messages ?? []), newMessage];
    if (prefs) {
      await this.collection('preferences').updateOne({ userId }, { $set: { messages } });
    } else {
      await this.collection('preferences').insertOne({
        _id: newId('pref'),
        userId,
        defaultRuntime: 'nextjs',
        deploymentEmails: true,
        productUpdates: true,
        messages,
      } as any);
    }
    return;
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
        messages: preferences.messages,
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
        { $set: { defaultRuntime: settings.preferences.defaultRuntime, deploymentEmails: settings.preferences.deploymentEmails, productUpdates: settings.preferences.productUpdates, messages: settings.preferences.messages } }
      );
    } else {
      await this.collection('preferences').insertOne({
        _id: newId('pref'),
        userId,
        defaultRuntime: settings.preferences.defaultRuntime,
        deploymentEmails: settings.preferences.deploymentEmails,
        productUpdates: settings.preferences.productUpdates,
        messages: settings.preferences.messages,
      } as any);
    }
    return;
  }

  async getSecurityOverview(userId: string): Promise<SecurityOverviewDto> {
    return {
      passwordChangedAt: null,
      twoFactor: {
        enabled: false,
        enabledAt: null,
        recoveryCodesLeft: 0,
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
    // Mark the workspace as active so the dormant account checker can track it.
    try {
      const workspace = await this.collection('workspaces').findOne({ ownerId: decoded.userId });
      if (workspace) {
        await this.collection('workspaces').updateOne(
          { id: workspace.id },
          { $set: { lastActiveAt: now } },
        );
      }
    } catch {
      /* ignore workspace touch failures */
    }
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

  async currentWorkspace(userId: string): Promise<Workspace> {
    const doc = await this.collection('workspaces').findOne({ ownerId: userId });
    if (!doc) throw new Error('Workspace not found');
    return {
      id: doc.id,
      name: doc.name,
      kind: doc.kind,
      plan: doc.plan as any,
      ownerId: doc.ownerId,
      lastActiveAt: doc.lastActiveAt ?? doc.createdAt,
      clusterClosedAt: doc.clusterClosedAt ?? null,
      dormantWarningSentAt: doc.dormantWarningSentAt ?? null,
      dormantWarning2SentAt: doc.dormantWarning2SentAt ?? null,
    };
  }

  async getWorkspace(id: string): Promise<Workspace | undefined> {
    const doc = await this.collection('workspaces').findOne({ id });
    if (!doc) return undefined;
    return {
      id: doc.id,
      name: doc.name,
      kind: doc.kind,
      plan: doc.plan as any,
      ownerId: doc.ownerId,
      lastActiveAt: doc.lastActiveAt ?? doc.createdAt,
      clusterClosedAt: doc.clusterClosedAt ?? null,
      dormantWarningSentAt: doc.dormantWarningSentAt ?? null,
      dormantWarning2SentAt: doc.dormantWarning2SentAt ?? null,
    };
  }

  async listAllWorkspaces(): Promise<Workspace[]> {
    const docs = await this.collection('workspaces').find({}).toArray();
    return docs.map((doc: any) => ({
      id: doc.id,
      name: doc.name,
      kind: doc.kind,
      plan: doc.plan as any,
      ownerId: doc.ownerId,
      lastActiveAt: doc.lastActiveAt ?? doc.createdAt,
      clusterClosedAt: doc.clusterClosedAt ?? null,
      dormantWarningSentAt: doc.dormantWarningSentAt ?? null,
      dormantWarning2SentAt: doc.dormantWarning2SentAt ?? null,
    }));
  }

  async updateWorkspace(
    workspaceId: string,
    update: { lastActiveAt?: string; clusterClosedAt?: string | null; dormantWarningSentAt?: string | null; dormantWarning2SentAt?: string | null },
  ): Promise<void> {
    const set: Record<string, unknown> = {};
    if (update.lastActiveAt !== undefined) set.lastActiveAt = update.lastActiveAt;
    if (update.clusterClosedAt !== undefined) set.clusterClosedAt = update.clusterClosedAt;
    if (update.dormantWarningSentAt !== undefined) set.dormantWarningSentAt = update.dormantWarningSentAt;
    if (update.dormantWarning2SentAt !== undefined) set.dormantWarning2SentAt = update.dormantWarning2SentAt;
    await this.collection('workspaces').updateOne({ id: workspaceId }, { $set: set });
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
      lastActiveAt: now,
      clusterClosedAt: null,
      dormantWarningSentAt: null,
      dormantWarning2SentAt: null,
    };
    await this.collection('workspaces').insertOne(workspace);
  }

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
        rootDirectory: string | null;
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
        rootDirectory: input.config.rootDirectory,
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
      workspaceId: doc.workspaceId,
    };
  }

  async listProjects(workspaceId: string): Promise<Project[]> {
    const docs = await this.collection('projects').find({ workspaceId }).toArray();
    return docs.map((d: any) => this.docToProject(d));
  }

  async allProjects(): Promise<Project[]> {
    const docs = await this.collection('projects').find({}).toArray();
    return docs.map((d: any) => this.docToProject(d));
  }

  async updateProject(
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
  ): Promise<Project | undefined> {
    const set: Record<string, unknown> = { updatedAt: isoNow() };
    if (update.name !== undefined) set.name = update.name;
    if (update.branch !== undefined) set.branch = update.branch;
    if (update.config) {
      if (update.config.buildCommand !== undefined) set['config.buildCommand'] = update.config.buildCommand;
      if (update.config.startCommand !== undefined) set['config.startCommand'] = update.config.startCommand;
      if (update.config.port !== undefined) set['config.port'] = update.config.port;
      if (update.config.rootDirectory !== undefined) set['config.rootDirectory'] = update.config.rootDirectory;
      if (update.config.customDomains !== undefined) set['config.customDomains'] = update.config.customDomains;
    }
    if (update.target !== undefined) set.target = update.target;
    await this.collection('projects').updateOne({ id }, { $set: set });
    const doc = await this.collection('projects').findOne({ id });
    if (!doc) return undefined;
    return this.docToProject(doc);
  }

  async updateProjectTarget(
    id: string,
    target: import('../types.js').ProjectDeploymentTarget,
  ): Promise<Project | undefined> {
    return this.updateProject(id, { target } as any);
  }

  async deleteProject(id: string): Promise<void> {
    await this.collection('projects').deleteOne({ id });
    await this.collection('deployments').deleteMany({ projectId: id });
    await this.collection('codepadDeploySources').deleteMany({ projectId: id });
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

  async createDeployment(
    projectId: string,
    options: {
      trigger: DeploymentTrigger;
      commitSha: string;
      commitMessage: string;
      author: { name: string; avatarUrl: string | null };
      createdAt?: string;
      config?: import('../types.js').DeploymentConfigSnapshot;
      previousLiveId?: string | null;
      branch?: string;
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
      commit: { sha: options.commitSha, message: options.commitMessage, branch: options.branch ?? project.branch, author: options.author },
      trigger: options.trigger,
      createdAt: now,
      durationSeconds: null,
      url: null,
      config: this.normalizeDeploymentConfig(options.config ?? project.config),
      previousLiveId: options.previousLiveId !== undefined ? options.previousLiveId : project.liveDeploymentId ?? null,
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
      config: this.normalizeDeploymentConfig(deployment.config),
      previousLiveId: deployment.previousLiveId,
    };
  }

  /** Fill in fields older deployment snapshots predate, so responses stay stable. */
  private normalizeDeploymentConfig(config: DeploymentConfigSnapshot): DeploymentConfigSnapshot {
    return {
      runtimeVersion: config.runtimeVersion,
      installCommand: config.installCommand ?? null,
      buildCommand: config.buildCommand ?? null,
      outputDirectory: config.outputDirectory ?? null,
      startCommand: config.startCommand ?? null,
      port: config.port ?? null,
      rootDirectory: config.rootDirectory ?? null,
      healthPath: config.healthPath ?? null,
      customDomains: config.customDomains ?? null,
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
      durationSeconds: doc.durationSeconds ?? null,
      providerReleaseId: doc.providerReleaseId ?? null,
      url: doc.url,
      config: doc.config,
      previousLiveId: doc.previousLiveId,
    };
  }

  async deploymentsOfProject(projectId: string): Promise<Deployment[]> {
    const docs = await this.collection('deployments').find({ projectId }).sort({ createdAt: -1 }).toArray();
    return docs.map((d: any) => this.docToDeployment(d));
  }

  async allDeployments(workspaceId: string): Promise<Deployment[]> {
    const projectIds = await this.collection('projects').find({ workspaceId }, { projection: { id: 1 } }).toArray();
    const ids = projectIds.map((p: any) => p.id);
    const docs = await this.collection('deployments').find({ projectId: { $in: ids } }).sort({ createdAt: -1 }).toArray();
    return docs.map((d: any) => this.docToDeployment(d));
  }

  async pageDeployments(workspaceId: string, options: DeploymentPageOptions): Promise<{ items: Deployment[]; total: number }> {
    const projects = await this.collection('projects').find({ workspaceId }, { projection: { id: 1 } }).toArray();
    const filter = deploymentPageFilter(projects.map((project: { id: string }) => project.id), options);
    const collection = this.collection('deployments');
    const [docs, total] = await Promise.all([
      collection.find(filter).sort(deploymentPageSort(options.sort)).skip((options.page - 1) * options.pageSize).limit(options.pageSize).toArray(),
      collection.countDocuments(filter),
    ]);
    return { items: docs.map((doc: DeploymentDoc) => this.docToDeployment(doc)), total };
  }

  async findGitDeployment(workspaceId: string, projectId: string, sha: string): Promise<Deployment | undefined> {
    if (!await this.collection('projects').findOne({ workspaceId, id: projectId }, { projection: { _id: 1 } })) return undefined;
    const doc = await this.collection('deployments').findOne({ projectId, trigger: 'git', 'commit.sha': sha });
    return doc ? this.docToDeployment(doc) : undefined;
  }

  async latestDeployment(projectId: string): Promise<Deployment | undefined> {
    const doc = await this.collection('deployments').findOne({ projectId }, { sort: { createdAt: -1 } });
    if (!doc) return undefined;
    return this.docToDeployment(doc);
  }

  async markLive(projectId: string, deploymentId: string): Promise<void> {
    await this.collection('deployments').updateMany({ projectId, live: true, id: { $ne: deploymentId } }, { $set: { live: false } });
    await this.collection('deployments').updateOne({ id: deploymentId }, { $set: { live: true } });
    await this.collection('projects').updateOne({ id: projectId }, { $set: { liveDeploymentId: deploymentId } });
    return;
  }

  async rollbackTo(projectId: string, deploymentId: string): Promise<Deployment | undefined> {
    return this.markLive(projectId, deploymentId).then(() => this.getDeployment(deploymentId));
  }

  async finishDeployment(deploymentId: string, state: DeploymentState): Promise<void> {
    await this.collection('deployments').updateOne({ id: deploymentId }, { $set: { state } });
    if (['RUNNING', 'BUILD_FAILED', 'DEPLOY_FAILED'].includes(state)) {
      const current = await this.collection('deployments').findOne({ id: deploymentId });
      if (current && current.durationSeconds == null) {
        const durationSeconds = Math.max(0, Math.round((Date.now() - Date.parse(current.createdAt)) / 1000));
        if (Number.isFinite(durationSeconds)) await this.collection('deployments').updateOne({ id: deploymentId, durationSeconds: null }, { $set: { durationSeconds } });
      }
    }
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

  async appendRequest(
    deployment: Deployment,
    error: boolean,
    city: string,
    status: number,
    latencyMs: number,
    path: string,
    responseBytes?: number,
  ): Promise<void> {
    const id = newId('req');
    const at = isoNow();
    const doc: RequestDoc = { _id: id, recordedAt: new Date(at), responseBytes, deploymentId: deployment.id, error, city, status, latencyMs, path, at };
    await this.collection('requests').insertOne(doc);
    return;
  }

  async getRequests(): Promise<TrafficPoint[]> {
    const docs = await this.collection('requests')
      .find()
      .sort({ at: -1 })
      .limit(MAX_REQUEST_LOG)
      .toArray();
    if (docs.length === 0) return [];

    // Request records are keyed by deploymentId, not projectId. Resolve the
    // owning project in one bounded query so all dashboard charts can group
    // traffic correctly without an N+1 database lookup.
    const deploymentIds = [...new Set(docs.map((doc: any) => String(doc.deploymentId ?? '')).filter(Boolean))];
    const deployments = await this.collection('deployments')
      .find({ id: { $in: deploymentIds } }, { projection: { id: 1, projectId: 1 } })
      .toArray();
    const projectByDeployment = new Map(
      deployments.map((deployment: any) => [String(deployment.id), String(deployment.projectId ?? '')]),
    );

    return docs.flatMap((doc: any) => {
      const projectId = projectByDeployment.get(String(doc.deploymentId ?? ''));
      if (!projectId) return [];
      return [{
        at: doc.at,
        projectId,
        error: Boolean(doc.error),
        city: doc.city ?? '',
        status: Number(doc.status ?? 0),
        latencyMs: Number(doc.latencyMs ?? 0),
        path: doc.path ?? '/',
      }];
    });
  }

  async requestsOfProject(projectId: string, since?: string, deploymentId?: string): Promise<TrafficPoint[]> {
    const deployments = await this.collection('deployments')
      .find({ projectId, ...(deploymentId && { id: deploymentId }) }, { projection: { id: 1 } })
      .toArray();
    const deploymentIds = deployments.map((deployment: any) => deployment.id);
    if (deploymentIds.length === 0) return [];
    const query = await this.collection('requests')
      .find({ deploymentId: { $in: deploymentIds }, ...(since && { at: { $gte: since } }) })
      .sort({ at: -1 });
    if (!since) query.limit(MAX_REQUEST_LOG);
    const docs = await query.toArray();
    return docs.map((doc: any) => ({
      at: doc.at,
      responseBytes: doc.responseBytes,
      projectId,
      error: Boolean(doc.error),
      city: doc.city ?? '',
      status: Number(doc.status ?? 0),
      latencyMs: Number(doc.latencyMs ?? 0),
      path: doc.path ?? '/',
    }));
  }

  async getLiveDeployments(): Promise<Deployment[]> {
    const docs = await this.collection('deployments').find({ live: true }).toArray();
    return docs.map((d: any) => this.docToDeployment(d));
  }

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

  async hasRunningNodes(): Promise<boolean> {
    const count = await this.collection('infrastructureResources').countDocuments({ kind: 'node', status: 'running' });
    return count > 0;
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
      provider: 'github', connected: doc.connected, account: doc.account,
      accessToken: doc.accessToken, lastSyncedAt: doc.lastSyncedAt ?? null,
    };
  }

  async getRepositories(userId: string, q?: string): Promise<GitRepository[]> {
    const filter: Record<string, unknown> = { userId, githubAvailable: { $ne: false } };
    if (!(await this.getConnection(userId)).connected) return [];
    if (q) filter.fullName = { $regex: escapeRegex(q), $options: 'i' };
    const docs = await this.collection('repositories').find(filter).toArray();
    return docs.map((d: any) => ({ id: d.id, fullName: d.fullName, private: d.private, defaultBranch: d.defaultBranch, updatedAt: d.updatedAt, projectId: d.projectId, rootDirectory: d.rootDirectory ?? null }));
  }

  async syncRepositories(userId: string, accessToken: string): Promise<void> {
    await this.syncGitHubRepositories(userId, accessToken);
    await this.collection('gitConnections').updateOne({ userId, accessToken }, { $set: { lastSyncedAt: isoNow() } });
  }

  private parseGitHubRepo(fullName: string): { owner: string; repo: string } {
    const parts = fullName.split('/');
    return { owner: parts[0], repo: parts[1] };
  }

  async getRepositoryArchive(userId: string, repositoryId: string, ref: string, projectId?: string): Promise<Buffer> {
    if (!this.db) throw new NotFoundException('Database not connected.');
    if (!ref || ref.length > 128 || /[\r\n]/.test(ref)) {
      throw new BadRequestException('Invalid repository ref.');
    }

    // CodePad repositories ship their inline files directly instead of GitHub.
    if (repositoryId.startsWith('pad_') && /^pad-[a-f0-9]{64}$/.test(ref)) {
      const snapshot = await this.collection('codepadDeploySources').findOne({
        _id: `${projectId}:${ref}`, projectId, repositoryId, userId,
      });
      if (!snapshot) throw new NotFoundException('The saved CodePad revision is unavailable.');
      return this.buildCodepadArchive(snapshot.files);
    }
    if (repositoryId.startsWith('codepad_') || repositoryId.startsWith('pad_')) {
      const padId = repositoryId.startsWith('pad_')
        ? repositoryId.slice('pad_'.length)
        : null;
      const padName = repositoryId.startsWith('codepad_')
        ? repositoryId.slice('codepad_'.length)
        : null;
      const padDoc = padId
        ? await this.collection('pads').findOne({ id: padId, userId })
        : await this.collection('pads').findOne({ userId, name: padName });
      if (!padDoc) throw new NotFoundException('CodePad not found.');
      return this.buildCodepadArchive(padDoc.files ?? []);
    }

    const repoDoc = await this.collection('repositories').findOne({ id: repositoryId, userId });
    if (!repoDoc?.fullName) throw new NotFoundException('Repository not found.');
    const connection = await this.collection('gitConnections').findOne({ userId });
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
    const declaredLength = Number(response.headers.get('content-length') ?? 0);
    if (declaredLength > MAX_SOURCE_ARCHIVE_BYTES) {
      await response.body?.cancel().catch(() => undefined);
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
        if (totalBytes > MAX_SOURCE_ARCHIVE_BYTES) {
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

  private async buildCodepadArchive(files: Pick<CodePadFile, 'path' | 'content'>[]): Promise<Buffer> {
    const dir = await mkdtemp(join(tmpdir(), 'codepad-'));
    try {
      for (const file of files) {
        const filePath = resolve(dir, file.path);
        const fromRoot = relative(dir, filePath);
        if (!fromRoot || fromRoot === '..' || fromRoot.startsWith('..' + sep) || file.path.includes('\0')) {
          throw new UnprocessableEntityException('Invalid CodePad file path.');
        }
        await mkdir(dirname(filePath), { recursive: true });
        await writeFile(filePath, file.content);
      }
      try {
        // A release ID binds to the digest, so identical files must produce identical bytes on retries.
        const { stdout } = await execFileAsync('tar', [
          '--sort=name', '--mtime=@0', '--owner=0', '--group=0', '--numeric-owner',
          '--mode=u+rwX,go+rX,go-w', '-czf', '-', '-C', dir, '.',
        ], { encoding: 'buffer', maxBuffer: MAX_SOURCE_ARCHIVE_BYTES, timeout: 30_000 });
        return stdout;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
          throw new UnprocessableEntityException('CodePad source archive exceeds the 25 MiB deployment limit.');
        }
        throw error;
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  async getBranches(repositoryId: string, userId?: string): Promise<GitBranch[]> {
    if (!userId) return [];
    const repository = await this.collection('repositories').findOne({ id: repositoryId, userId });
    const connection = await this.getConnection(userId);
    if (!repository || !connection.connected || !connection.accessToken) return [];
    const { owner, repo } = this.parseGitHubRepo(String(repository.fullName));
    const branches = await this.githubPages<{ name: string; commit: { sha: string } }>(
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/branches`,
      connection.accessToken,
    );
    return branches.map(({ name, commit }) => ({ name, commit: { sha: commit.sha, message: '' } }));
  }

  async getDirectoryContents(
    userId: string,
    repositoryId: string,
    path: string,
    branch: string,
  ): Promise<GitDirectoryEntry[]> {
    const repo = await this.collection('repositories').findOne({ id: repositoryId, userId });
    if (!repo) throw new Error('Repository not found');

    const normalizedPath = path.replace(/^\/+|\/+$/g, '');

    // CodePad repositories aren't hosted on GitHub — list their files locally.
    if (String(repo.fullName).startsWith('codepad/') || String(repo.id).startsWith('pad_')) {
      const pad = String(repo.id).startsWith('pad_')
        ? await this.collection('pads').findOne({ id: String(repo.id).slice('pad_'.length), userId })
        : await this.collection('pads').findOne(
            { userId, name: String(repo.fullName).slice('codepad/'.length) },
            { sort: { updatedAt: -1 } },
          );
      return this.directoryEntriesFromFiles(
        normalizedPath,
        (pad?.files ?? []).map((f: any) => ({ path: String(f.path), size: String(f.content ?? '').length })),
      );
    }

    const connection = await this.collection('gitConnections').findOne({ userId });
    if (!connection?.accessToken) throw new Error('GitHub access token not found. Please reconnect GitHub.');
    const [owner, name] = String(repo.fullName).split('/');
    const url = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/contents/${encodeURIComponent(normalizedPath)}`;
    const params = new URLSearchParams();
    if (branch) params.set('ref', branch);
    const response = await fetch(`${url}?${params.toString()}`, {
      headers: { Authorization: `Bearer ${connection.accessToken}`, 'User-Agent': 'deplogram-backend', Accept: 'application/vnd.github+json' },
      signal: AbortSignal.timeout(30_000),
      redirect: 'follow',
    });
    if (!response.ok) throw new Error(`GitHub could not list directory contents (HTTP ${response.status})`);
    const entries: any[] = await response.json();
    if (!Array.isArray(entries)) throw new Error('GitHub returned an unexpected directory listing');
    return entries.map((e: any) => ({
      id: String(e.path),
      name: String(e.path).split('/').pop() ?? String(e.path),
      path: String(e.path),
      type: e.type === 'dir' ? ('directory' as const) : ('file' as const),
      size: typeof e.size === 'number' ? e.size : 0,
    }));
  }

  /** Fold a flat CodePad file list into a one-level directory listing for `path`. */
  private directoryEntriesFromFiles(
    path: string,
    files: Array<{ path: string; size: number }>,
  ): GitDirectoryEntry[] {
    const prefix = path ? `${path}/` : '';
    const directories = new Map<string, GitDirectoryEntry>();
    const direct: GitDirectoryEntry[] = [];
    for (const file of files) {
      if (!file.path.startsWith(prefix)) continue;
      const rest = file.path.slice(prefix.length);
      if (!rest) continue;
      const slash = rest.indexOf('/');
      if (slash === -1) {
        direct.push({ id: file.path, name: rest, path: file.path, type: 'file', size: file.size });
      } else {
        const name = rest.slice(0, slash);
        const directoryPath = prefix + name;
        directories.set(directoryPath, { id: directoryPath, name, path: directoryPath, type: 'directory', size: 0 });
      }
    }
    return [...directories.values(), ...direct].sort((a, b) =>
      a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'directory' ? -1 : 1,
    );
  }

  async setRepositoryRootDirectory(
    userId: string,
    repositoryId: string,
    directoryPath: string,
  ): Promise<void> {
    await this.collection('repositories').updateOne(
      { id: repositoryId, userId },
      { $set: { rootDirectory: directoryPath, updatedAt: isoNow() } },
    );
  }

  async detect(
    userId: string,
    repositoryId: string,
    branch: string,
    rootDirectory = '',
  ): Promise<GitDetection> {
    const repo = await this.collection('repositories').findOne({ id: repositoryId, userId });
    if (!repo) return emptyDetection();
    const root = normalizeRootDirectory(rootDirectory);

    // CodePad repositories live in the pads collection, not on GitHub.
    if (String(repo.fullName).startsWith('codepad/') || String(repo.id).startsWith('pad_')) {
      const pad = String(repo.id).startsWith('pad_')
        ? await this.collection('pads').findOne({ id: String(repo.id).slice('pad_'.length), userId })
        : await this.collection('pads').findOne(
            { userId, name: String(repo.fullName).slice('codepad/'.length) },
            { sort: { updatedAt: -1 } },
          );
      const rawFiles: any[] = Array.isArray(pad?.files) ? pad.files : [];
      const files = rawFiles
        .map((file: any): DetectableFile | null => {
          const path = String(file.path);
          if (root && !path.startsWith(`${root}/`)) return null;
          const relativePath = root ? path.slice(root.length + 1) : path;
          return { path: relativePath, content: String(file.content ?? '') };
        })
        .filter((file: DetectableFile | null): file is DetectableFile => file !== null);
      return detectRuntime(files);
    }

    const connection = await this.collection('gitConnections').findOne({ userId });
    if (!connection?.accessToken) return emptyDetection();
    const [owner, name] = String(repo.fullName).split('/');
    return detectGitHubRuntime({
      owner,
      name,
      branch,
      rootDirectory: root,
      accessToken: connection.accessToken,
    });
  }

  async disconnectGit(userId: string): Promise<void> {
    await this.collection('gitConnections').deleteOne({ userId });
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

  async githubAuthCallback(code: string, userId: string): Promise<{ userId: string; account: string }> {
    const clientId = process.env.GITHUB_CLIENT_ID;
    const clientSecret = process.env.GITHUB_CLIENT_SECRET;
    if (!clientId || !clientSecret) {
      throw new Error('GitHub OAuth is not configured: set GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET');
    }
    if (!code) throw new Error('GitHub OAuth callback is missing the authorization code');
    const res = await fetch('https://github.com/login/oauth/access_token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ client_id: clientId, client_secret: clientSecret, code, redirect_uri: githubCallbackUrl() }),
      signal: AbortSignal.timeout(10_000),
    });
    const json: any = await res.json().catch(() => ({}));
    const accessToken: string | null = json.access_token ?? null;
    if (!accessToken) {
      throw new Error(`GitHub authorization failed: ${json.error_description ?? json.error ?? 'no access token returned'}`);
    }
    const account = await this.fetchGitHubAccount(accessToken);
    await this.syncGitHubRepositories(userId, accessToken);
    await this.collection('gitConnections').updateOne(
      { userId },
      { $set: { connected: true, account, accessToken, lastSyncedAt: isoNow() }, $setOnInsert: { _id: newId('gitconn'), userId } },
      { upsert: true },
    );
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

  private async syncGitHubRepositories(userId: string, accessToken: string): Promise<void> {
    const repositories = await this.githubPages<{
      id: number; full_name: string; private: boolean; default_branch: string; updated_at: string;
    }>('/user/repos?sort=updated', accessToken);
    const collection = this.collection('repositories');
    const ids = repositories.map((repo) => `repo_${repo.id}`);
    if (ids.length) {
      await collection.bulkWrite(repositories.map((repo, index) => ({
        updateOne: {
          filter: { userId, id: ids[index] },
          update: {
            $set: {
              fullName: repo.full_name, private: repo.private,
              defaultBranch: repo.default_branch, updatedAt: repo.updated_at, githubAvailable: true,
            },
            $setOnInsert: { userId, id: ids[index], projectId: null, rootDirectory: null },
          },
          upsert: true,
        },
      })));
    }
    await collection.updateMany({ userId, id: { $nin: ids } }, { $set: { githubAvailable: false } });
  }

  private async githubPages<T>(path: string, token: string): Promise<T[]> {
    const items: T[] = [];
    const url = new URL(path, 'https://api.github.com');
    url.searchParams.set('per_page', '100');
    for (let page = 1; ; page += 1) {
      url.searchParams.set('page', String(page));
      const response = await fetch(url, {
        headers: { Authorization: `Bearer ${token}`, 'User-Agent': 'deplogram-backend', Accept: 'application/vnd.github+json' },
        signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok) throw new BadGatewayException(`GitHub returned HTTP ${response.status}.`);
      const batch = await response.json() as T[];
      if (!Array.isArray(batch)) throw new BadGatewayException('GitHub returned an invalid response.');
      items.push(...batch);
      if (batch.length < 100) return items;
    }
  }

  async listPads(userId: string): Promise<CodePadSummary[]> {
    const docs = await this.collection('pads').find({ userId }).toArray();
    return docs.map((d: any) => ({ id: d.id, name: d.name, runtime: d.runtime, fileCount: d.files.length, paths: d.files.map((f: any) => f.path), updatedAt: d.updatedAt, projectId: d.projectId }));
  }

  async ownsPad(userId: string, id: string): Promise<boolean> {
    return Boolean(await this.collection('pads').findOne({ id, userId }, { projection: { _id: 1 } }));
  }

  async ownsRun(userId: string, runId: string, padId?: string): Promise<boolean> {
    const run = await this.collection('runs').findOne({ id: runId }, { projection: { padId: 1 } });
    if (!run?.padId || (padId && run.padId !== padId)) return false;
    return this.ownsPad(userId, run.padId);
  }

  async getPad(id: string): Promise<CodePad | undefined> {
    const doc = await this.collection('pads').findOne({ id });
    if (!doc) return undefined;
    return { id: doc.id, userId: doc.userId, name: doc.name, runtime: doc.runtime, entry: doc.entry, projectId: doc.projectId, updatedAt: doc.updatedAt, files: doc.files };
  }

  async createPad(userId: string, name: string, template: 'static' | 'node' | 'python'): Promise<CodePad> {
    const id = newId('pad');
    const now = isoNow();
    const starterFiles: Record<typeof template, { entry: string; files: { path: string; content: string }[] }> = {
      static: {
        entry: 'index.html',
        files: [{ path: 'index.html', content: '<!doctype html>\n<html lang="en">\n<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Hello</title></head>\n<body><h1>Hello from CodePad</h1></body>\n</html>' }],
      },
      node: {
        entry: 'index.js',
        files: [
          { path: 'package.json', content: JSON.stringify({ name: 'codepad-app', version: '1.0.0', private: true, type: 'module', scripts: { start: 'node index.js' }, dependencies: { express: '^4.21.2' } }, null, 2) },
          { path: 'index.js', content: "import express from 'express';\n\nconst app = express();\nconst port = Number(process.env.PORT) || 3000;\n\napp.get('/', (_req, res) => {\n  res.send('Hello from CodePad!');\n});\n\napp.listen(port, '0.0.0.0', () => {\n  console.log(\x60Server running on port ${port}\x60);\n});\n" },
        ],
      },
      python: {
        entry: 'main.py',
        files: [{ path: 'main.py', content: "from http.server import BaseHTTPRequestHandler, HTTPServer\nimport os\n\nclass Handler(BaseHTTPRequestHandler):\n    def do_GET(self):\n        self.send_response(200)\n        self.send_header('Content-type', 'text/plain')\n        self.end_headers()\n        self.wfile.write(b'Hello from CodePad!')\n\nport = int(os.environ.get('PORT', '3000'))\nHTTPServer(('0.0.0.0', port), Handler).serve_forever()\n" }],
      },
    };
    const starter = starterFiles[template];
    const pad: PadDoc = {
      _id: id,
      id,
      userId,
      name,
      runtime: template,
      entry: starter.entry,
      projectId: null,
      updatedAt: now,
      files: starter.files.map((file) => ({ ...file, updatedAt: now })),
    };
    await this.collection('pads').insertOne(pad);
    return { id: pad.id, userId: pad.userId, name: pad.name, runtime: pad.runtime, entry: pad.entry, projectId: pad.projectId, updatedAt: pad.updatedAt, files: pad.files };
  }

  async updatePad(id: string, name: string): Promise<CodePad | undefined> {
    await this.collection('pads').updateOne({ id }, { $set: { name, updatedAt: isoNow() } });
    const doc = await this.collection('pads').findOne({ id });
    if (!doc) return undefined;
    return { id: doc.id, userId: doc.userId, name: doc.name, runtime: doc.runtime, entry: doc.entry, projectId: doc.projectId, updatedAt: doc.updatedAt, files: doc.files };
  }

  async deletePad(id: string): Promise<boolean> {
    const res = await this.collection('pads').deleteOne({ id });
    return res.deletedCount > 0;
  }

  async savePadFile(id: string, path: string, content: string): Promise<CodePadFile | undefined> {
    const updatedAt = isoNow();
    const file = { path, content, updatedAt };
    const result = await this.collection('pads').updateOne({ id }, [{
      $set: {
        updatedAt,
        files: {
          $cond: [
            { $in: [{ $literal: path }, '$files.path'] },
            { $map: {
              input: '$files', as: 'file',
              in: { $cond: [{ $eq: ['$$file.path', { $literal: path }] }, { $literal: file }, '$$file'] },
            } },
            { $concatArrays: ['$files', { $literal: [file] }] },
          ],
        },
      },
    }]);
    return result.matchedCount ? file : undefined;
  }

  async renamePadFile(id: string, from: string, to: string): Promise<CodePad | 'exists' | undefined> {
    const result = await this.collection('pads').updateOne({ id, 'files.path': { $ne: to } }, [{
      $set: {
        updatedAt: isoNow(),
        entry: { $cond: [{ $eq: ['$entry', { $literal: from }] }, { $literal: to }, '$entry'] },
        files: {
          $map: {
            input: '$files', as: 'file',
            in: {
              $cond: [
                { $eq: ['$$file.path', { $literal: from }] },
                { $mergeObjects: ['$$file', { path: { $literal: to } }] },
                '$$file',
              ],
            },
          },
        },
      },
    }]);
    const updated = await this.getPad(id);
    return !result.matchedCount && updated ? 'exists' : updated;
  }

  async deletePadFile(id: string, path: string): Promise<CodePad | undefined> {
    await this.collection('pads').updateOne({ id }, {
      $pull: { files: { path } }, $set: { updatedAt: isoNow() },
    });
    return this.getPad(id);
  }

  async startPadRun(padId: string): Promise<string | undefined> {
    const pad = await this.getPad(padId);
    if (!pad) return undefined;
    if (pad.runtime !== 'static') {
      throw new ConflictException('CodePad execution requires the workspace cluster.');
    }
    const now = isoNow();
    const id = newId('run');
    await this.collection('runs').insertOne({
      _id: id, id, padId, status: 'done', exitCode: 0,
      startedAt: now, finishedAt: now, lines: [], n: 0,
    });
    return id;
  }

  async stopPadRun(id: string): Promise<void> {
    const run = await this.collection('runs').findOne({ id });
    if (run && run.status === 'running') {
      await this.collection('runs').updateOne(
        { id },
        { $set: { status: 'done', exitCode: 1, finishedAt: isoNow() } },
      );
    }
  }

  async getRunLogs(
    id: string,
    after: number,
  ): Promise<{ lines: CodePadRunLogLine[]; done: boolean; exitCode: number | null } | undefined> {
    const run = await this.collection('runs').findOne({ id });
    if (!run) return undefined;
    const lines = run.lines.filter((l: CodePadRunLogLine) => l.n > after);
    return {
      lines,
      done: run.status === 'done' || run.status === 'error',
      exitCode: run.exitCode,
    };
  }

  async recordCodePadSample(padId: string, runId: string, cpu: number, memory: number, at: string, id = newId('crs')): Promise<void> {
    await this.collection('codepad_resource_samples').updateOne(
      { _id: id },
      { $setOnInsert: { id, padId, runId, source: 'pad-runtime', cpu, memory, at } },
      { upsert: true },
    );
  }

  async getCodePadMetrics(padId: string, range: string): Promise<CodePadMetrics> {
    const metricsRange = range === '1h' || range === '7d' ? range : '24h';
    const hour = 60 * 60 * 1000;
    const duration = metricsRange === '1h' ? hour : metricsRange === '24h' ? 24 * hour : 7 * 24 * hour;
    const bucketSize = metricsRange === '1h' ? hour / 12 : metricsRange === '24h' ? hour : 6 * hour;
    const end = Date.now();
    const start = end - duration;
    const firstBucket = Math.floor(start / bucketSize) * bucketSize;

    // Legacy MongoDB samples measured the API server's CPU and RSS.
    const samples: Array<{ at: string; cpu: number; memory: number }> = await this.collection('codepad_resource_samples')
      .find({ padId, source: 'pad-runtime', at: { $gte: new Date(start).toISOString(), $lt: new Date(end).toISOString() } })
      .sort({ at: 1 })
      .toArray();

    const series = Array.from({ length: Math.ceil((end - firstBucket) / bucketSize) }, (_, index) => ({
      t: new Date(firstBucket + index * bucketSize).toISOString(),
      cpu: 0,
      memory: 0,
      samples: 0,
    }));
    let totalCpu = 0;
    let totalMemory = 0;
    let peakCpu = 0;
    let peakMemory = 0;
    let sampleCount = 0;
    let latest: CodePadMetrics['latest'] = null;
    for (const sample of samples) {
      const bucket = series[Math.floor((Date.parse(sample.at) - firstBucket) / bucketSize)];
      if (!bucket || !Number.isFinite(sample.cpu) || !Number.isFinite(sample.memory) || sample.cpu < 0 || sample.memory < 0) continue;

      bucket.cpu += sample.cpu;
      bucket.memory += sample.memory;
      bucket.samples += 1;
      totalCpu += sample.cpu;
      totalMemory += sample.memory;
      peakCpu = Math.max(peakCpu, sample.cpu);
      peakMemory = Math.max(peakMemory, sample.memory);
      sampleCount += 1;
      latest = { t: sample.at, cpu: sample.cpu, memory: sample.memory };
    }

    const average = (sum: number, count: number) => count === 0 ? 0 : Math.round(100 * sum / count) / 100;
    return {
      range: metricsRange,
      summary: {
        avgCpu: average(totalCpu, sampleCount),
        peakCpu,
        avgMemory: average(totalMemory, sampleCount),
        peakMemory,
        sampleCount,
      },
      series: series.map((bucket) => ({
        ...bucket,
        cpu: average(bucket.cpu, bucket.samples),
        memory: average(bucket.memory, bucket.samples),
      })),
      latest,
    };
  }

  async deployPad(
    id: string,
  ): Promise<DeployPadResult | undefined> {
    const pad = await this.collection('pads').findOne({ id });
    if (!pad) return undefined;

    const workspaceId = (await this.currentWorkspace(pad.userId)).id;
    const repositoryId = `pad_${pad.id}`;
    const existing = await this.collection('projects').findOne(
      { workspaceId, repository: repositoryId },
      { sort: { liveDeploymentId: -1, createdAt: 1 } },
    );

    const startCommand = pad.runtime === 'node'
      ? `(node -e 'process.exit(require("./package.json").scripts?.start ? 0 : 1)' 2>/dev/null && exec npm start; exec node ${shellQuote(pad.entry || 'index.js')})`
      : pad.runtime === 'python' ? `python3 ${shellQuote(pad.entry || 'main.py')}` : null;
    const installCommand = pad.runtime === 'node' && (pad as PadDoc).files.some((file) => file.path === 'package.json')
      ? 'if [ -f package-lock.json ] || [ -f npm-shrinkwrap.json ]; then npm ci; else npm install; fi'
      : null;
    const config = {
      installCommand, buildCommand: null, startCommand, port: startCommand ? 3000 : null, rootDirectory: null,
    };
    const projectId = existing?.id ?? `project_${createHash('sha256').update(repositoryId).digest('hex')}`;
    let project = existing ? this.docToProject(existing) : undefined;
    if (!project) {
      try {
        project = await this.createProject(pad.userId, {
          name: pad.name, repositoryId, branch: 'main', runtime: pad.runtime, config, env: [], target: null,
        }, projectId);
      } catch (error) {
        if ((error as { code?: number }).code !== 11000) throw error;
        project = await this.getProject(projectId);
        if (!project || project.workspaceId !== workspaceId || project.repository !== repositoryId) throw error;
      }
    }

    const files = (pad as PadDoc).files.map(({ path, content }) => ({ path, content }))
      .sort((a, b) => a.path === b.path ? 0 : a.path < b.path ? -1 : 1);
    const ref = `pad-${createHash('sha256').update(JSON.stringify(files)).digest('hex')}`;
    await this.collection('codepadDeploySources').updateOne(
      { _id: `${projectId}:${ref}` },
      { $setOnInsert: { projectId, repositoryId, userId: pad.userId, files } },
      { upsert: true },
    );
    const deployment = await this.createDeployment(projectId, {
      trigger: 'manual',
      commitSha: ref,
      commitMessage: `Deploy ${pad.name} from CodePad`,
      author: { name: 'CodePad', avatarUrl: null },
      config: { ...project.config, ...config },
    });
    await this.collection('pads').updateOne({ id, userId: pad.userId }, { $set: { projectId } });
    return { project, deployment };
  }

  async getStorageList(
    path: string,
  ): Promise<{ path: string; items: StorageItem[]; public: boolean; publicFrom: string | null } | undefined> {
    const coll = this.collection('storage_items');
    const exists = path === '' || (await coll.findOne({ path, kind: 'folder' })) != null;
    if (!exists) return undefined;
    const prefix = path === '' ? '' : `${path}/`;
    const docs: Record<string, unknown>[] = await coll.find(
      { path: { $regex: `^${escapeRegex(prefix)}[^/]+$` } },
      { projection: { bytes: 0 } },
    ).toArray();
    const items = docs.map((doc) => this.storageDocToItem(doc));
    const publicFrom = await this.storagePublicFrom(path);
    return { path, items, public: publicFrom != null, publicFrom };
  }

  async searchStorage(q: string): Promise<StorageItem[]> {
    const docs = await this.collection('storage_items')
      .find({ name: { $regex: q, $options: 'i' } })
      .limit(50)
      .toArray();
    return docs.map((d: any) => this.storageDocToItem(d));
  }

  async getStorageFolders(): Promise<string[]> {
    const docs = await this.collection('storage_items').find({ kind: 'folder' }).toArray();
    return docs.map((d: any) => d.path);
  }

  async createStorageFolder(
    path: string,
  ): Promise<StorageItem | 'exists' | 'no-parent'> {
    const coll = this.collection('storage_items');
    const existing = await coll.findOne({ path });
    if (existing) return 'exists';
    const parent = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
    if (parent && !(await coll.findOne({ path: parent, kind: 'folder' }))) return 'no-parent';
    const now = isoNow();
    const folder = {
      _id: newId('folder'),
      path,
      kind: 'folder' as const,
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
    await coll.insertOne(folder);
    return this.storageDocToItem(folder);
  }

  async completeStorageUpload(
    token: string,
    bytes: ArrayBuffer,
    workspaceId: string,
  ): Promise<StorageItem | undefined> {
    if (!this.client) throw new ServiceUnavailableException('Storage database is unavailable.');
    const uploadFilter = () => ({
      token,
      kind: { $ne: 'share' },
      path: { $regex: `^${escapeRegex(workspaceId + '/')}` },
      size: bytes.byteLength,
      expiresAt: { $gt: isoNow() },
    });
    const links = this.collection('storage_links');
    const pending = await links.findOne(uploadFilter(), { projection: { storageInstanceId: 1 } });
    if (!pending) return undefined;
    const instanceId = pending.storageInstanceId ?? await this.workspaceStorageInstance(workspaceId);
    await this.drainStorageObjectGarbage();
    const fileId = newId('file');
    const objectKey = `uploads/${workspaceId}/${fileId}`;
    const garbage = this.collection('storage_object_gc');
    // Keep an entry until the metadata transaction commits so interrupted uploads can be reclaimed.
    await garbage.insertOne({ _id: objectKey, workspaceId, storageInstanceId: instanceId, after: new Date(Date.now() + 10 * 60 * 1000) });
    const payload = Buffer.from(bytes);
    const checksum = createHash('sha256').update(payload).digest('hex');
    const stored = await this.controlPlane.uploadClusterStorage(workspaceId, instanceId, objectKey, payload);
    if (!stored || stored.size !== payload.length || stored.checksum !== checksum) {
      throw new BadGatewayException('The cluster could not confirm the stored file.');
    }

    try {
      return await this.client.withSession((session) => session.withTransaction(async () => {
        const link = await links.findOne(uploadFilter(), { session });
        if (!link) return undefined;

        // Updating the same workspace document serializes competing uploads and plan changes.
        const workspace = await this.collection('workspaces').findOneAndUpdate(
          { id: workspaceId },
          { $inc: { storageQuotaRevision: 1 } },
          { session, projection: { plan: 1 } },
        );
        if (!workspace) return undefined;
        const used = await this.getStorageUsage(workspaceId, session);
        if (used + bytes.byteLength > objectStorageLimitBytes(workspace.plan)) {
          throw new UnprocessableEntityException('Not enough space left on your plan for this file.');
        }

        const { path, contentType } = link;
        const files = this.collection('storage_items');
        const parentPath = path.slice(0, path.lastIndexOf('/'));
        if (!(await files.findOne({ path: parentPath, kind: 'folder' }, { session, projection: { _id: 1 } }))) {
          throw new NotFoundException('That folder no longer exists.');
        }
        const now = isoNow();
        const file = {
          _id: fileId,
          path,
          kind: 'file' as const,
          name: path.split('/').pop()!,
          size: stored.size,
          contentType,
          items: null,
          createdAt: now,
          updatedAt: now,
          thumbnailUrl: null,
          public: false,
          publicUrl: null,
          objectKey,
          storageInstanceId: instanceId,
        };
        const reservation = await garbage.deleteOne({ _id: objectKey, deleting: { $ne: true } }, { session });
        if (reservation.deletedCount !== 1) return undefined;
        await files.insertOne(file, { session });
        await links.deleteOne({ _id: link._id }, { session });
        return this.storageDocToItem(file);
      }));
    } catch (error) {
      if (error instanceof MongoServerError && error.code === 11000) {
        throw new ConflictException("There's already something with that name here.");
      }
      if (error instanceof MongoServerError && error.code === 20 && error.message.includes('Transaction numbers are only allowed')) {
        throw new ServiceUnavailableException('Storage uploads require a MongoDB replica set or sharded cluster.');
      }
      throw error;
    }
  }

  async createStorageUpload(
    path: string,
    size: number,
    contentType: string,
  ): Promise<{ uploadUrl: string } | undefined> {
    const workspaceId = path.split('/')[0];
    const workspace = await this.collection('workspaces').findOne({ id: workspaceId }, { projection: { plan: 1 } });
    if (!workspace || await this.getStorageUsage(workspaceId) + size > objectStorageLimitBytes(workspace.plan)) {
      return undefined;
    }
    const storageInstanceId = await this.workspaceStorageInstance(workspaceId);
    const token = `upt_${secureRandomBytes(24).toString('base64url')}`;
    const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
    await this.collection('storage_links').insertOne({
      _id: newId('storagelink'),
      token,
      path,
      size,
      contentType,
      storageInstanceId,
      expiresAt,
      createdAt: isoNow(),
    });
    return { uploadUrl: `/v1/storage/uploads/${token}` };
  }

  private async workspaceStorageInstance(workspaceId: string): Promise<string> {
    const resources = await this.listInfrastructureResources(workspaceId, 'instance');
    const instance = resources.reverse().find(resource =>
      resource.provider === 'nairacloud' && resource.status === 'running' && resource.legacyResourceId);
    if (!instance?.legacyResourceId) {
      throw new ConflictException('Start a cluster in this workspace before using storage.');
    }
    return instance.legacyResourceId;
  }

  async renameStorageItem(
    path: string,
    name: string,
    makePublic?: boolean,
  ): Promise<StorageItem | null | 'exists' | 'missing'> {
    const coll = this.collection('storage_items');
    if (makePublic !== undefined) {
      const item = await coll.findOne({ path, kind: 'folder' });
      if (!item) return null;
      await coll.updateOne({ path }, { $set: { public: makePublic, updatedAt: isoNow() } });
      const updated = await coll.findOne({ path });
      return updated ? this.storageDocToItem(updated) : null;
    }
    if (!name) return 'missing';
    const item = await coll.findOne({ path });
    if (!item) return 'missing';
    const dir = path.slice(0, path.lastIndexOf('/'));
    const newPath = dir ? `${dir}/${name}` : name;
    const exists = await coll.findOne({ path: newPath });
    if (exists) return 'exists';
    await coll.updateOne({ path }, { $set: { path: newPath, name, updatedAt: isoNow() } });
    const updated = await coll.findOne({ path: newPath });
    return updated ? this.storageDocToItem(updated) : null;
  }

  async moveStorageItems(paths: string[], to: string): Promise<number | 'bad-target'> {
    const coll = this.collection('storage_items');
    const target = await coll.findOne({ path: to, kind: 'folder' });
    if (!target) return 'bad-target';
    const toPrefix = `${to}/`;
    for (const p of paths) {
      if (p === to || p.startsWith(`${toPrefix}`)) return 'bad-target';
      const prefix = `${p}/`;
      const docs = await coll.find({ path: { $regex: `^${escapeRegex(prefix)}` } }).toArray();
      for (const doc of docs) {
        let newPath = doc.path;
        if (doc.path === p) newPath = to;
        else if (doc.path.startsWith(prefix)) newPath = `${to}/${doc.path.slice(prefix.length)}`;
        else continue;
        await coll.updateOne({ _id: doc._id }, { $set: { path: newPath, updatedAt: isoNow() } });
      }
    }
    return paths.length;
  }

  async deleteStorageItems(paths: string[]): Promise<{ deleted: number; freed: number }> {
    const coll = this.collection('storage_items');
    const garbage = this.collection('storage_object_gc');
    let deleted = 0;
    let freed = 0;
    for (const path of paths) {
      const filter = path === '' ? {} : {
        $or: [{ path }, { path: { $regex: `^${escapeRegex(path)}/` } }],
      };
      const cursor = coll.find(filter, { projection: { _id: 1, path: 1, objectKey: 1, storageInstanceId: 1 } });
      for await (const doc of cursor) {
        if (typeof doc.objectKey === 'string' && typeof doc.storageInstanceId === 'string') {
          await garbage.updateOne({ _id: doc.objectKey }, {
            $setOnInsert: { after: new Date(), workspaceId: doc.path.split('/')[0], storageInstanceId: doc.storageInstanceId },
          }, { upsert: true });
        }
        const removed = await coll.findOneAndDelete(
          { _id: doc._id, path: doc.path },
          { projection: { kind: 1, size: 1 } },
        );
        if (!removed) continue;
        if (removed.kind === 'file') freed += removed.size ?? 0;
        deleted += 1;
      }
    }
    await this.drainStorageObjectGarbage();
    return { deleted, freed };
  }

  private async drainStorageObjectGarbage(): Promise<void> {
    try {
      const garbage = this.collection('storage_object_gc');
      const entries = await garbage.find({ after: { $lte: new Date() } }).sort({ after: 1 }).limit(5).toArray();
      await Promise.all(entries.map(async ({ _id: key, workspaceId, storageInstanceId }: {
        _id: string; workspaceId?: string; storageInstanceId?: string;
      }) => {
        if (!workspaceId || !storageInstanceId) return;
        const retryAfter = new Date(Date.now() + 5 * 60 * 1000);
        const claim = await garbage.findOneAndUpdate(
          { _id: key, after: { $lte: new Date() } },
          { $set: { deleting: true, after: retryAfter } },
        );
        if (!claim) return;
        try {
          if (await this.collection('storage_items').findOne({ objectKey: key }, { projection: { _id: 1 } })) {
            return;
          }
          await this.controlPlane.deleteClusterStorage(workspaceId, storageInstanceId, key);
          await garbage.deleteOne({ _id: key });
        } catch {
          this.logger.warn('Cluster object cleanup will retry.');
        }
      }));
    } catch {
      this.logger.warn('Could not process cluster object cleanup.');
    }
  }

  private async readStorageBytes(doc: { path: string; objectKey?: string; storageInstanceId?: string; bytes?: Buffer | Binary }): Promise<Buffer | null> {
    if (doc.objectKey && doc.storageInstanceId) {
      return this.controlPlane.downloadClusterStorage(doc.path.split('/')[0], doc.storageInstanceId, doc.objectKey);
    }
    if (doc.objectKey && !doc.bytes) throw new ConflictException('This file needs to be migrated to its workspace cluster.');
    return doc.bytes instanceof Binary ? Buffer.from(doc.bytes.value()) : doc.bytes ?? null;
  }

  async previewStorage(
    path: string,
  ): Promise<{ url: string | null; text: string | null; truncated: boolean } | undefined> {
    const doc = await this.collection('storage_items').findOne({ path, kind: 'file' });
    if (!doc) return undefined;
    const contentType = doc.contentType ?? '';
    const previewable = contentType.startsWith('text/') || contentType.includes('json') ||
      /^(image\/(png|jpeg|gif|webp|avif)|audio\/(mpeg|ogg|wav)|video\/(mp4|webm))$/.test(contentType);
    if (!previewable || (doc.objectKey && doc.size > 8 * 1024 * 1024)) {
      return { url: null, text: null, truncated: false };
    }
    const bytes = await this.readStorageBytes(doc);
    if (contentType.startsWith('text/') || contentType.includes('json')) {
      const text = bytes?.toString('utf8') ?? '';
      return { url: null, text: text.slice(0, 10_000), truncated: text.length > 10_000 };
    }
    const canPreview = /^(image\/(png|jpeg|gif|webp|avif)|audio\/(mpeg|ogg|wav)|video\/(mp4|webm))$/.test(contentType);
    const url = canPreview && bytes && bytes.length <= 8 * 1024 * 1024
      ? `data:${contentType};base64,${bytes.toString('base64')}`
      : null;
    return { url, text: null, truncated: false };
  }

  async downloadStorage(
    path: string,
  ): Promise<{ bytes: Buffer | null; contentType: string | null; name: string | null } | undefined> {
    const doc = await this.collection('storage_items').findOne({ path, kind: 'file' });
    if (!doc) return undefined;
    const bytes = await this.readStorageBytes(doc);
    return { bytes: bytes ?? null, contentType: doc.contentType ?? null, name: doc.name ?? null };
  }

  async createStorageLink(
    path: string,
    expiresIn: '1h' | '1d' | '7d',
  ): Promise<{ url: string; expiresAt: string } | undefined> {
    const doc = await this.collection('storage_items').findOne({ path, kind: 'file' });
    if (!doc) return undefined;
    const hours = expiresIn === '1h' ? 1 : expiresIn === '1d' ? 24 : 168;
    const expiresAt = new Date(Date.now() + hours * 60 * 60 * 1000).toISOString();
    const token = `slink_${secureRandomBytes(24).toString('base64url')}`;
    await this.collection('storage_links').insertOne({
      _id: newId('storagelink'),
      token,
      path,
      kind: 'share',
      itemId: doc._id,
      size: doc.size,
      contentType: doc.contentType,
      expiresAt,
      createdAt: isoNow(),
    });
    return { url: `/v1/storage/shared/${token}`, expiresAt };
  }

  async resolveStorageLink(token: string): Promise<string | undefined> {
    const link = await this.collection('storage_links').findOne({
      token, kind: 'share', expiresAt: { $gt: isoNow() },
    });
    if (!link?.itemId) return undefined;
    const item = await this.collection('storage_items').findOne({ _id: link.itemId, kind: 'file' });
    return item?.path;
  }

  private storageDocToItem(doc: any): StorageItem {
    return {
      kind: doc.kind,
      name: doc.name,
      path: doc.path,
      workspaceId: undefined,
      size: doc.size ?? 0,
      contentType: doc.contentType ?? null,
      items: doc.items ?? null,
      createdAt: doc.createdAt,
      updatedAt: doc.updatedAt,
      thumbnailUrl: doc.thumbnailUrl ?? null,
      public: Boolean(doc.public),
      publicUrl: doc.publicUrl ?? null,
    };
  }

  private async storagePublicFrom(path: string): Promise<string | null> {
    const parts = path.split('/').filter(Boolean);
    for (let i = parts.length; i > 0; i--) {
      const parent = parts.slice(0, i).join('/');
      const doc = await this.collection('storage_items').findOne({ path: parent, kind: 'folder', public: true });
      if (doc) return parent;
    }
    return null;
  }

  async getStorageUsage(workspaceId: string, session?: ClientSession): Promise<number> {
    const prefix = `${workspaceId}/`;
    const result = await this.collection('storage_items').aggregate([
      { $match: { kind: 'file', path: { $regex: `^${escapeRegex(prefix)}` } } },
      { $group: { _id: null, total: { $sum: '$size' } } },
    ], { session }).toArray();
    return result.length > 0 ? result[0].total : 0;
  }

  async findWebhookWorkspace(url: string): Promise<string | undefined> {
    const endpoint = await this.collection('webhookEndpoints').findOne({ url });
    return endpoint?._id;
  }

  async getWebhookEndpoint(workspaceId: string): Promise<WebhookEndpoint | null> {
    const endpoint = await this.collection('webhookEndpoints').findOne({ _id: workspaceId });
    return endpoint ? { url: endpoint.url, createdAt: endpoint.createdAt } : null;
  }

  async rotateWebhookEndpoint(workspaceId: string, url: string, onlyIfMissing?: boolean): Promise<WebhookEndpoint> {
    const collection = this.collection('webhookEndpoints');
    const endpoint = { url, createdAt: isoNow() };
    const result = await collection.findOneAndUpdate(
      { _id: workspaceId },
      onlyIfMissing ? { $setOnInsert: endpoint } : { $set: endpoint },
      { upsert: true, returnDocument: 'after' },
    );
    return { url: result.url, createdAt: result.createdAt };
  }

  async listWebhookRequests(workspaceId: string): Promise<WebhookRequest[]> {
    return this.collection('webhookRequests').find(
      { workspaceId }, { projection: { _id: 0, workspaceId: 0 } },
    ).sort({ receivedAt: -1, _id: -1 }).limit(50).toArray();
  }

  async clearWebhookRequests(workspaceId: string): Promise<void> {
    await this.collection('webhookRequests').deleteMany({ workspaceId });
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
      workspaceId,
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

  async getWebhookRequest(workspaceId: string, id: string): Promise<WebhookRequest | undefined> {
    const request = await this.collection('webhookRequests').findOne(
      { _id: id, workspaceId }, { projection: { _id: 0, workspaceId: 0 } },
    );
    return request ?? undefined;
  }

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

  async revokeApiKey(userId: string, id: string): Promise<boolean> {
    const res = await this.collection('apiKeys').deleteOne({ id, createdBy: userId });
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

  // ── billing / payments ──────────────────────────────────────────────────────

  async createPayment(input: {
    userId: string; workspaceId: string; reference: string; amountNgn: number;
    planId?: string; status: 'PENDING' | 'SUCCESS' | 'FAILED';
  }): Promise<{ id: string }> {
    const id = newId('pay');
    const now = isoNow();
    await this.collection('payments').insertOne({
      _id: id, id, userId: input.userId, workspaceId: input.workspaceId,
      reference: input.reference, planId: input.planId ?? null,
      amountNgn: input.amountNgn, status: input.status,
      createdAt: now, updatedAt: now,
    });
    return { id };
  }

  async getPaymentByReference(reference: string): Promise<{
    id: string; reference: string; userId: string; workspaceId: string;
    planId?: string; amountNgn: number; status: 'PENDING' | 'SUCCESS' | 'FAILED';
    createdAt: string; updatedAt: string;
  } | null> {
    const d = await this.collection('payments').findOne({ reference });
    if (!d) return null;
    return { id: d.id, reference: d.reference, userId: d.userId, workspaceId: d.workspaceId, planId: d.planId || undefined, amountNgn: d.amountNgn, status: d.status, createdAt: d.createdAt, updatedAt: d.updatedAt };
  }

  async getPaymentById(id: string): Promise<{
    id: string; reference: string; userId: string; workspaceId: string;
    planId?: string; amountNgn: number; status: 'PENDING' | 'SUCCESS' | 'FAILED';
    createdAt: string; updatedAt: string;
  } | null> {
    const d = await this.collection('payments').findOne({ id });
    if (!d) return null;
    return { id: d.id, reference: d.reference, userId: d.userId, workspaceId: d.workspaceId, planId: d.planId || undefined, amountNgn: d.amountNgn, status: d.status, createdAt: d.createdAt, updatedAt: d.updatedAt };
  }

  async updatePaymentStatus(reference: string, status: 'PENDING' | 'SUCCESS' | 'FAILED'): Promise<void> {
    await this.collection('payments').updateOne({ reference }, { $set: { status, updatedAt: isoNow() } });
  }

  async listPendingPayments(): Promise<Array<{ id: string; reference: string; userId: string; workspaceId: string; planId?: string; amountNgn: number; status: string }>> {
    const docs = await this.collection('payments').find({ status: { $nin: ['SUCCESS', 'FAILED'] } }).toArray();
    return docs.map((d: any) => ({ id: d.id, reference: d.reference, userId: d.userId, workspaceId: d.workspaceId, planId: d.planId || undefined, amountNgn: d.amountNgn, status: d.status }));
  }

  async listPayments(userId: string, page: number, limit: number): Promise<{
    items: Array<{ id: string; reference: string; amountNgn: number; status: string; createdAt: string; updatedAt: string }>;
    meta: { total: number; page: number; limit: number; totalPages: number };
  }> {
    const [total, docs] = await Promise.all([
      this.collection('payments').countDocuments({ userId }),
      this.collection('payments').find({ userId }).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).toArray(),
    ]);
    return {
      items: docs.map((d: any) => ({ id: d.id, reference: d.reference, amountNgn: d.amountNgn, status: d.status, createdAt: d.createdAt, updatedAt: d.updatedAt })),
      meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
    };
  }

  async createSubscription(input: {
    userId: string; workspaceId: string; planId: string;
    status: 'ACTIVE' | 'GRACE' | 'PAST_DUE' | 'CANCELED' | 'SUSPENDED' | 'UNPAID';
    nextBillingDate: string; graceEndsAt: string | null; instanceId?: string;
  }): Promise<{ id: string }> {
    const id = newId('sub');
    const now = isoNow();
    await this.collection('subscriptions').insertOne({
      _id: id, id, userId: input.userId, workspaceId: input.workspaceId,
      planId: input.planId, status: input.status,
      nextBillingDate: input.nextBillingDate, graceEndsAt: input.graceEndsAt,
      instanceId: input.instanceId ?? null,
      createdAt: now, updatedAt: now,
    });
    return { id };
  }

  async getSubscriptionById(id: string): Promise<{
    id: string; userId: string; workspaceId: string; planId: string;
    status: 'ACTIVE' | 'GRACE' | 'PAST_DUE' | 'CANCELED' | 'SUSPENDED' | 'UNPAID';
    nextBillingDate: string; graceEndsAt: string | null;
    instanceId?: string; createdAt: string; updatedAt: string;
  } | null> {
    const d = await this.collection('subscriptions').findOne({ id });
    if (!d) return null;
    return { id: d.id, userId: d.userId, workspaceId: d.workspaceId, planId: d.planId, status: d.status, nextBillingDate: d.nextBillingDate, graceEndsAt: d.graceEndsAt, instanceId: d.instanceId || undefined, createdAt: d.createdAt, updatedAt: d.updatedAt };
  }

  async getSubscriptionByUserAndWorkspace(userId: string, workspaceId: string): Promise<{
    id: string; planId: string; status: string; nextBillingDate: string;
    graceEndsAt: string | null; instanceId?: string;
  } | null> {
    const d = await this.collection('subscriptions').findOne({ userId, workspaceId });
    if (!d) return null;
    return { id: d.id, planId: d.planId, status: d.status, nextBillingDate: d.nextBillingDate, graceEndsAt: d.graceEndsAt, instanceId: d.instanceId || undefined };
  }

  async listSubscriptions(userId: string, workspaceId: string): Promise<Array<{
    id: string; planId: string; status: string; nextBillingDate: string;
    graceEndsAt: string | null; instanceId?: string;
    createdAt: string; updatedAt: string;
  }>> {
    const docs = await this.collection('subscriptions').find({ userId, workspaceId }).sort({ createdAt: -1 }).toArray();
    return docs.map((d: any) => ({ id: d.id, planId: d.planId, status: d.status, nextBillingDate: d.nextBillingDate, graceEndsAt: d.graceEndsAt, instanceId: d.instanceId || undefined, createdAt: d.createdAt, updatedAt: d.updatedAt }));
  }

  async updateSubscription(id: string, update: { planId?: string }): Promise<void> {
    const set: Record<string, unknown> = {};
    if (update.planId !== undefined) set.planId = update.planId;
    set.updatedAt = isoNow();
    await this.collection('subscriptions').updateOne({ id }, { $set: set });
  }

  async updateSubscriptionStatus(id: string, status: 'ACTIVE' | 'GRACE' | 'PAST_DUE' | 'CANCELED' | 'SUSPENDED' | 'UNPAID'): Promise<void> {
    await this.collection('subscriptions').updateOne({ id }, { $set: { status, updatedAt: isoNow() } });
  }

  async listSubscriptionsDueForRenewal(now: Date): Promise<Array<{ id: string; userId: string; workspaceId: string; planId: string; nextBillingDate: string }>> {
    const docs = await this.collection('subscriptions').find({
      status: 'ACTIVE',
      nextBillingDate: { $lte: now.toISOString() },
    }).toArray();
    return docs.map((d: any) => ({ id: d.id, userId: d.userId, workspaceId: d.workspaceId, planId: d.planId, nextBillingDate: d.nextBillingDate }));
  }

  async listExpiredGraceSubscriptions(now: Date): Promise<Array<{ id: string; userId: string; workspaceId: string; planId: string }>> {
    const docs = await this.collection('subscriptions').find({
      status: 'GRACE',
      graceEndsAt: { $lt: now.toISOString() },
    }).toArray();
    return docs.map((d: any) => ({ id: d.id, userId: d.userId, workspaceId: d.workspaceId, planId: d.planId }));
  }

  async listSubscriptionsExpiringBetween(start: Date, end: Date, cutoff: Date): Promise<Array<{ id: string; userId: string; workspaceId: string; planId: string; nextBillingDate: string }>> {
    const docs = await this.collection('subscriptions').find({
      status: 'ACTIVE',
      nextBillingDate: { $gte: start.toISOString(), $lte: end.toISOString() },
      $or: [
        { expiryReminderSentAt: null },
        { expiryReminderSentAt: { $lt: cutoff.toISOString() } },
      ],
    }).toArray();
    return docs.map((d: any) => ({ id: d.id, userId: d.userId, workspaceId: d.workspaceId, planId: d.planId, nextBillingDate: d.nextBillingDate }));
  }

  async createInvoice(input: {
    userId: string; workspaceId: string; subscriptionId?: string;
    paymentId?: string; amountNgn: number; status: 'DUE' | 'PAID' | 'VOID' | 'OVERDUE';
    dueDate: string; paidAt: string | null;
    lineItems: Array<{ plan: string; count: number; unitPriceNgn: number; amountNgn: number }>;
  }): Promise<{ id: string }> {
    const id = newId('inv');
    const now = isoNow();
    const number = `NC-${String(await this.collection('invoices').countDocuments() + 1).padStart(6, '0')}`;
    await this.collection('invoices').insertOne({
      _id: id, id, number, userId: input.userId, workspaceId: input.workspaceId,
      subscriptionId: input.subscriptionId ?? null, paymentId: input.paymentId ?? null,
      amountNgn: input.amountNgn, status: input.status,
      dueDate: input.dueDate, paidAt: input.paidAt,
      lineItems: input.lineItems,
      createdAt: now, updatedAt: now,
    });
    return { id };
  }

  async getInvoice(id: string, userId: string): Promise<{
    id: string; number: string; amountNgn: number; status: 'DUE' | 'PAID' | 'VOID' | 'OVERDUE';
    dueDate: string; paidAt: string | null;
    lineItems: any[]; createdAt: string; updatedAt: string;
  } | null> {
    const d = await this.collection('invoices').findOne({ id, userId });
    if (!d) return null;
    return { id: d.id, number: d.number, amountNgn: d.amountNgn, status: d.status, dueDate: d.dueDate, paidAt: d.paidAt, lineItems: d.lineItems, createdAt: d.createdAt, updatedAt: d.updatedAt };
  }

  async listInvoices(userId: string, page: number, limit: number): Promise<{
    items: Array<{ id: string; number: string; amountNgn: number; status: string; dueDate: string; paidAt: string | null; lineItems: any[]; createdAt: string }>;
    meta: { total: number; page: number; limit: number; totalPages: number };
  }> {
    const [total, docs] = await Promise.all([
      this.collection('invoices').countDocuments({ userId }),
      this.collection('invoices').find({ userId }).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).toArray(),
    ]);
    return {
      items: docs.map((d: any) => ({ id: d.id, number: d.number, amountNgn: d.amountNgn, status: d.status, dueDate: d.dueDate, paidAt: d.paidAt, lineItems: d.lineItems, createdAt: d.createdAt })),
      meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
    };
  }

  async createPaymentMethod(input: {
    userId: string; authorizationCode?: string | null; last4?: string | null;
    cardType?: string | null; bank?: string | null; expMonth?: number | null;
    expYear?: number | null; isDefault: boolean;
  }): Promise<{ id: string }> {
    const id = newId('pm');
    const now = isoNow();
    if (input.isDefault) {
      await this.collection('paymentMethods').updateMany({ userId: input.userId, isDefault: true }, { $set: { isDefault: false } });
    }
    await this.collection('paymentMethods').insertOne({
      _id: id, id, userId: input.userId,
      authorizationCode: input.authorizationCode ?? null,
      last4: input.last4 ?? null, cardType: input.cardType ?? null,
      bank: input.bank ?? null, expMonth: input.expMonth ?? null,
      expYear: input.expYear ?? null, isDefault: input.isDefault,
      createdAt: now,
    });
    return { id };
  }

  async getDefaultPaymentMethod(userId: string): Promise<{
    id: string; authorizationCode?: string | null; last4?: string | null;
    cardType: string | null; bank: string | null;
    expMonth: number | null; expYear: number | null; isDefault: boolean;
  } | null> {
    const d = await this.collection('paymentMethods').findOne({ userId, isDefault: true });
    if (!d) return null;
    return { id: d.id, authorizationCode: d.authorizationCode || undefined, last4: d.last4 || undefined, cardType: d.cardType || null, bank: d.bank || null, expMonth: d.expMonth || null, expYear: d.expYear || null, isDefault: d.isDefault };
  }

  async listPaymentMethods(userId: string): Promise<Array<{
    id: string; last4: string | null; cardType: string | null;
    bank: string | null; expMonth: number | null; expYear: number | null;
    isDefault: boolean; createdAt: string;
  }>> {
    const docs = await this.collection('paymentMethods').find({ userId }).sort({ createdAt: -1 }).toArray();
    return docs.map((d: any) => ({ id: d.id, last4: d.last4 || null, cardType: d.cardType || null, bank: d.bank || null, expMonth: d.expMonth || null, expYear: d.expYear || null, isDefault: d.isDefault, createdAt: d.createdAt }));
  }

  async deletePaymentMethod(id: string, userId: string): Promise<boolean> {
    const res = await this.collection('paymentMethods').deleteOne({ id, userId });
    return res.deletedCount > 0;
  }

  async getPlanById(planId: string): Promise<{ id: string; name: string; slug: string; priceNgn: number } | null> {
    // Deplogram plans are in-memory from PlansService; look up by slug or id
    try {
      const plansMod = await import('../plans/plans.service.js');
      const svc = new plansMod.PlansService();
      const all = svc.listPublic();
      const p = all.find((pl: any) => pl.id === planId || pl.slug === planId);
      if (!p) return null;
      return { id: p.id, name: p.name, slug: p.slug, priceNgn: p.priceNgn };
    } catch {
      return null;
    }
  }

  async listAllPlans?(): Promise<Array<{ id: string; name: string; slug: string; priceNgn: number }>> {
    try {
      const plansMod = await import('../plans/plans.service.js');
      const svc = new plansMod.PlansService();
      return svc.listPublic().map((p: any) => ({ id: p.id, name: p.name, slug: p.slug, priceNgn: p.priceNgn }));
    } catch {
      return [];
    }
  }

  async getCurrentWorkspaceId(userId: string): Promise<string> {
    const ws = await this.currentWorkspace(userId);
    return ws.id;
  }

  async withTransaction?(fn: (tx: any) => Promise<void>): Promise<void> {
    const session = this.client?.startSession();
    if (!session) return fn({});
    try {
      await session.withTransaction(async () => {
        await fn(session);
      });
    } finally {
      await session.endSession();
    }
  }

  async updatePaymentStatusInTx?(tx: any, id: string, status: 'PENDING' | 'SUCCESS' | 'FAILED'): Promise<void> {
    await this.collection('payments').updateOne({ id }, { $set: { status, updatedAt: isoNow() } }, { session: tx });
  }

  async upsertPaymentMethodInTx?(tx: any, input: {
    userId: string; authorizationCode?: string | null; last4?: string | null;
    cardType?: string | null; bank?: string | null; expMonth?: number | null;
    expYear?: number | null; isDefault: boolean;
  }): Promise<void> {
    if (input.isDefault) {
      await this.collection('paymentMethods').updateMany({ userId: input.userId, isDefault: true }, { $set: { isDefault: false } }, { session: tx });
    }
    const id = newId('pm');
    const now = isoNow();
    await this.collection('paymentMethods').insertOne({
      _id: id, id, userId: input.userId,
      authorizationCode: input.authorizationCode ?? null,
      last4: input.last4 ?? null, cardType: input.cardType ?? null,
      bank: input.bank ?? null, expMonth: input.expMonth ?? null,
      expYear: input.expYear ?? null, isDefault: input.isDefault,
      createdAt: now,
    }, { session: tx });
  }

  async createSubscriptionInTx?(tx: any, input: {
    userId: string; workspaceId: string; planId: string;
    status: 'ACTIVE' | 'GRACE' | 'PAST_DUE' | 'CANCELED' | 'SUSPENDED' | 'UNPAID';
    nextBillingDate: string; graceEndsAt: string | null;
  }): Promise<void> {
    const id = newId('sub');
    const now = isoNow();
    await this.collection('subscriptions').insertOne({
      _id: id, id, userId: input.userId, workspaceId: input.workspaceId,
      planId: input.planId, status: input.status,
      nextBillingDate: input.nextBillingDate, graceEndsAt: input.graceEndsAt,
      instanceId: null, createdAt: now, updatedAt: now,
    }, { session: tx });
  }

  async createInvoiceInTx?(tx: any, input: {
    userId: string; workspaceId: string; subscriptionId?: string;
    paymentId?: string; amountNgn: number; status: 'DUE' | 'PAID' | 'VOID' | 'OVERDUE';
    dueDate: string; paidAt: string | null;
    lineItems: Array<{ plan: string; count: number; unitPriceNgn: number; amountNgn: number }>;
  }): Promise<void> {
    const id = newId('inv');
    const now = isoNow();
    const number = `NC-${String(await this.collection('invoices').countDocuments() + 1).padStart(6, '0')}`;
    await this.collection('invoices').insertOne({
      _id: id, id, number, userId: input.userId, workspaceId: input.workspaceId,
      subscriptionId: input.subscriptionId ?? null, paymentId: input.paymentId ?? null,
      amountNgn: input.amountNgn, status: input.status,
      dueDate: input.dueDate, paidAt: input.paidAt,
      lineItems: input.lineItems, createdAt: now, updatedAt: now,
    }, { session: tx });
  }
}

