import { acquireWorkspaceSlot, workspaceAdmissionKey, workspaceBuildConcurrency, WORKSPACE_ADMISSION_COLLECTION, type WorkspaceOwner, type WorkspaceSlot } from './workspace-admission';
import { guestArtifactCommitCommand, guestArtifactRestoreCommand, parseGuestArtifactCommit } from './release-performance';
import type { SshSession } from '../nodes/onboarding/ssh-executor';
import { ConflictException, Inject, Injectable, NotFoundException, OnModuleInit } from '@nestjs/common';
import { GridFSBucket, ObjectId } from 'mongodb';
import { type ClusterObjectStore, ObjectStoreError } from '../cluster-object-store';
import { clusterStorageForInstance } from '../guest-cluster-storage';
import { createHash } from 'node:crypto';
import { InstanceModel, PartnerProgramModel } from '@nairacloud/mongoose';
import { MongooseService } from '@nairacloud/mongoose';
import { ConfigService } from '@nestjs/config';
import { aes256GcmEncrypt } from '@nairacloud/common';
import { RELEASE_JOB_DISPATCHER } from './release-job-dispatcher';
import type { ReleaseJobDispatcher } from './release-job-dispatcher';

const MAX_ARTIFACT_BYTES = 25 * 1024 * 1024;
const RELEASE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const SHA256_RE = /^[a-f0-9]{64}$/i;

export interface SubmitReleaseInput {
  deploymentId: string;
  instanceId: string;
  projectId: string;
  artifactBase64: string;
  sha256: string;
  installCommand?: string;
  buildCommand?: string;
  outputDirectory?: string;
  rootDirectory?: string;
  stripTopLevel?: boolean;
  env?: Record<string, string>;
  startCommand: string;
  port: number;
  healthPath?: string;
  customDomains?: string[];
}

@Injectable()
export class ReleaseDeploymentsService implements OnModuleInit {
  private readonly bucketName = 'deplogramReleaseArtifacts';

  constructor(
    private readonly mongoose: MongooseService,
    @Inject(RELEASE_JOB_DISPATCHER) private readonly releaseJobs: ReleaseJobDispatcher,
    private readonly config: ConfigService,
  ) {}

  acquireWorkspaceAdmission(instance: WorkspaceOwner, partnerId: string, warn: (message: string) => void) {
    return acquireWorkspaceSlot(
      this.db().collection<WorkspaceSlot>(WORKSPACE_ADMISSION_COLLECTION),
      workspaceAdmissionKey(instance, partnerId),
      workspaceBuildConcurrency(this.config.get<string>('BUILD_WORKSPACE_CONCURRENCY')),
      warn,
    );
  }

  async onModuleInit(): Promise<void> {
    workspaceBuildConcurrency(this.config.get<string>('BUILD_WORKSPACE_CONCURRENCY'));
    const db = this.mongoose.connection.db;
    if (!db) throw new Error('MongoDB is not connected');
    await db.collection(WORKSPACE_ADMISSION_COLLECTION).createIndex(
      { expiresAt: 1 },
      { expireAfterSeconds: 0, name: 'workspace_release_admission_expiry' },
    );
    await db.collection('deplogramReleases').createIndex(
      { partnerId: 1, deploymentId: 1 },
      { unique: true, name: 'deplogram_release_partner_deployment_unique' },
    );
    await db.collection('deplogramProjectRoutes').createIndex(
      { partnerId: 1, projectId: 1 },
      { unique: true, name: 'deplogram_project_route_unique' },
    );
    await db.collection('deplogramReleases').createIndex(
      { partnerId: 1, projectId: 1, createdAt: -1 },
      { name: 'deplogram_release_project_history' },
    );
    await db.collection('deplogramReleases').createIndex(
      { partnerId: 1, instanceId: 1, createdAt: -1 },
      { name: 'deplogram_release_instance_history' },
    );
    await db.collection('deplogramReleases').createIndex(
      { status: 1, createdAt: 1, _id: 1 },
      { name: 'deplogram_release_pending_recovery' },
    );
    await db.collection('deplogramReleases').createIndex(
      { status: 1, updatedAt: 1, _id: 1 },
      { name: 'deplogram_release_running_reconciliation' },
    );
  }

  private projectRouteCollection() {
    return this.db().collection('deplogramProjectRoutes');
  }

  private projectRouteLabel(projectId: string): string {
    return `project-${createHash('sha256').update(projectId).digest('hex').slice(0, 12)}`;
  }

  async ensureProjectRoute(partnerId: string, projectId: string, instanceId: string, customDomains: string[] = []) {
    const collection = this.projectRouteCollection();
    const routeLabel = this.projectRouteLabel(projectId);
    const normalizedDomains = [...new Set(customDomains.map((domain) => String(domain).trim().toLowerCase()).filter(Boolean))];
    if (normalizedDomains.length) {
      const conflict = await collection.findOne({
        partnerId,
        instanceId,
        projectId: { $ne: projectId },
        customDomains: { $in: normalizedDomains },
      });
      if (conflict) {
        throw new ConflictException('A custom domain is already assigned to another project on this cluster.');
      }
    }
    let route = await collection.findOne({ partnerId, projectId });
    if (route && route.instanceId !== instanceId) {
      if (route.pendingReleaseId) {
        throw new ConflictException('A project cannot be migrated while one of its releases is activating.');
      }
      const previousInstanceId = route.instanceId;
      await collection.updateOne(
        { partnerId, projectId, instanceId: previousInstanceId, pendingReleaseId: null },
        { $set: {
          instanceId,
          routeLabel,
          customDomains: normalizedDomains,
          activeReleaseId: null,
          activePort: null,
          pendingReleaseId: null,
          pendingPort: null,
          migratedFromInstanceId: previousInstanceId,
          updatedAt: new Date(),
        } },
      );
      await this.db().collection('deplogramReleases').updateMany(
        { partnerId, projectId, instanceId: previousInstanceId, status: 'ACTIVE' },
        { $set: { status: 'SUPERSEDED', supersededAt: new Date(), updatedAt: new Date() } },
      );
      route = await collection.findOne({ partnerId, projectId });
      if (route?.instanceId !== instanceId) {
        throw new ConflictException('Could not move the project route onto its workspace cluster.');
      }
    }
    if (!route) {
      try {
        await collection.insertOne({
          partnerId, projectId, instanceId, routeLabel,
          customDomains: normalizedDomains,
          activeReleaseId: null, activePort: null,
          pendingReleaseId: null, pendingPort: null,
          createdAt: new Date(), updatedAt: new Date(),
        });
      } catch (error) {
        route = await collection.findOne({ partnerId, projectId });
        if (!route) throw error;
        if (route.instanceId !== instanceId) {
          throw new ConflictException('A project is already assigned to another cluster.');
        }
      }
      route ??= await collection.findOne({ partnerId, projectId });
    } else {
      await collection.updateOne(
        { partnerId, projectId, instanceId },
        { $set: { customDomains: [...new Set(customDomains.map((domain) => String(domain).trim().toLowerCase()).filter(Boolean))], updatedAt: new Date() } },
      );
      route = await collection.findOne({ partnerId, projectId });
    }
    if (!route) throw new Error('Could not initialize the project route');
    return route;
  }

  async getProjectRoute(partnerId: string, projectId: string) {
    return this.projectRouteCollection().findOne({ partnerId, projectId });
  }

  async beginProjectRouteRelease(
    partnerId: string,
    projectId: string,
    releaseId: string,
    candidatePort: number,
  ) {
    const result = await this.projectRouteCollection().updateOne(
      { partnerId, projectId },
      { $set: { pendingReleaseId: releaseId, pendingPort: candidatePort, updatedAt: new Date() } },
    );
    if (!result.matchedCount) throw new NotFoundException('Project route not found');
  }

  async activateProjectRoute(partnerId: string, projectId: string, releaseId: string, port: number) {
    const result = await this.projectRouteCollection().updateOne(
      { partnerId, projectId, pendingReleaseId: releaseId },
      { $set: { activeReleaseId: releaseId, activePort: port, pendingReleaseId: null, pendingPort: null, updatedAt: new Date() } },
    );
    if (!result.matchedCount) throw new ConflictException('Project route changed during release activation');
  }

  async clearPendingProjectRoute(partnerId: string, projectId: string, releaseId: string) {
    await this.projectRouteCollection().updateOne(
      { partnerId, projectId, pendingReleaseId: releaseId },
      { $set: { pendingReleaseId: null, pendingPort: null, updatedAt: new Date() } },
    );
  }

  private db() {
    const db = this.mongoose.connection.db;
    if (!db) throw new Error('MongoDB is not connected');
    return db;
  }

  private bucket(): GridFSBucket {
    return new GridFSBucket(this.db(), { bucketName: this.bucketName });
  }


  /** Dispatch through the durable queue port; the workspace principal is
   * carried as partnerId and revalidated by the worker before touching compute. */
  private async enqueueRelease(releaseId: string, partnerId: string): Promise<void> {
    await this.releaseJobs.dispatchRelease({ releaseId, partnerId });
  }

  async submit(partnerId: string, input: SubmitReleaseInput, ownerUserId?: string) {
    this.validate(input);
    const partner = await PartnerProgramModel.findOne({ _id: partnerId, isActive: true }).lean();
    if (!partner) throw new NotFoundException('Partner program not found');

    const instance = await InstanceModel.findOne({
      _id: input.instanceId,
      partnerId,
      ...(ownerUserId ? { userId: ownerUserId } : {}),
      deletedAt: null,
      status: 'RUNNING',
    }).lean() as any;
    if (!instance) throw new NotFoundException('A running instance belonging to this partner was not found');

    const buffer = Buffer.from(input.artifactBase64, 'base64');
    if (buffer.length > MAX_ARTIFACT_BYTES) {
      throw new ConflictException('Artifact must be between 1 byte and 25 MiB');
    }
    let actualSha: string | null = null;
    let sourceArtifactFileId: string | null = null;
    if (buffer.length > 0) {
      actualSha = createHash('sha256').update(buffer).digest('hex');
      if (actualSha !== input.sha256.toLowerCase()) {
        throw new ConflictException('Artifact SHA-256 does not match the uploaded bytes');
      }
      sourceArtifactFileId = await this.storeSourceArtifact(
        partnerId,
        input.deploymentId,
        input.instanceId,
        buffer,
        actualSha,
      );
    }

    const projectRoute = await this.ensureProjectRoute(
      partnerId,
      input.projectId,
      input.instanceId,
      input.customDomains ?? [],
    );

    const releases = this.db().collection('deplogramReleases');
    const existing = await releases.findOne({ partnerId, deploymentId: input.deploymentId });
    if (existing) {
      if (existing.instanceId !== input.instanceId || existing.projectId !== input.projectId) {
        throw new ConflictException('A deployment ID cannot be moved to a different project or instance');
      }
      if (existing.sourceArtifactSha256 !== actualSha) {
        throw new ConflictException('A deployment ID is immutable and already has a different artifact');
      }
      if (['ACTIVE', 'SUPERSEDED', 'RECOVERY_REQUIRED'].includes(existing.status)) {
        return this.publicRelease(existing);
      }
      if (!['PENDING', 'RUNNING', 'FAILED'].includes(existing.status)) {
        return this.publicRelease(existing);
      }
      if (existing.status === 'FAILED') {
        await releases.updateOne(
          { _id: existing._id, partnerId, status: 'FAILED' },
          { $set: { status: 'PENDING', error: null, updatedAt: new Date() } },
        );
      }
      await this.enqueueRelease(String(existing._id), partnerId);
      return this.publicRelease({
        ...existing,
        status: existing.status === 'RUNNING' ? 'RUNNING' : 'PENDING',
      });
    }

    const doc = {
      partnerId,
      deploymentId: input.deploymentId,
      instanceId: input.instanceId,
      projectId: input.projectId,
      routeLabel: projectRoute.routeLabel,
      customDomains: projectRoute.customDomains ?? [],
      sourceArtifactFileId,
      sourceArtifactSha256: actualSha,
      artifactFileId: null,
      artifactSha256: null,
      artifactBytes: null,
      installCommand: input.installCommand?.trim() || null,
      buildCommand: input.buildCommand?.trim() || null,
      outputDirectory: input.outputDirectory?.trim() || null,
      rootDirectory: input.rootDirectory?.trim() || '',
      stripTopLevel: input.stripTopLevel === true,
      envEnc: aes256GcmEncrypt(JSON.stringify(input.env ?? {}), this.config.getOrThrow<string>('ONBOARD_ENC_KEY')),
      startCommand: input.startCommand.trim(),
      port: input.port,
      healthPath: input.healthPath ?? '/',
      status: 'PENDING',
      eventSequence: 2,
      events: [
        { sequence: 1, step: 'clone', state: 'succeeded', message: 'Source archive uploaded and SHA-256 verified', at: new Date() },
        { sequence: 2, step: 'install', state: 'skipped', message: 'No separate dependency-install stage is configured', at: new Date() },
      ],
      previousRoutes: null,
      previousReleaseId: null,
      previousReleasePort: null,
      candidatePort: null,
      logStreamId: null,
      error: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    const result = await releases.insertOne(doc);
    await this.enqueueRelease(String(result.insertedId), partnerId);
    return this.publicRelease({ ...doc, _id: result.insertedId }, this.instanceUrl(instance, projectRoute.routeLabel));
  }

  async rollback(partnerId: string, releaseId: string, deploymentId: string, ownerUserId?: string) {
    if (!RELEASE_ID_RE.test(deploymentId)) throw new ConflictException('Invalid deployment ID');
    const source = await this.db().collection('deplogramReleases').findOne({
      _id: this.objectId(releaseId),
      partnerId,
      status: { $in: ['ACTIVE', 'SUPERSEDED'] },
    });
    if (!source || !source.artifactFileId || !source.artifactSha256) {
      throw new NotFoundException('A previously activated immutable release artifact was not found');
    }
    if (ownerUserId) {
      const ownedInstance = await InstanceModel.findOne({
        _id: source.instanceId,
        partnerId,
        userId: ownerUserId,
        deletedAt: null,
      }).select('_id').lean();
      if (!ownedInstance) throw new NotFoundException('Release not found');
    }
    const existing = await this.db().collection('deplogramReleases').findOne({ partnerId, deploymentId });
    if (existing) {
      if (existing.instanceId !== source.instanceId || existing.projectId !== source.projectId) {
        throw new ConflictException('A rollback deployment ID cannot be moved to a different project or instance');
      }
      if (existing.artifactSha256 !== source.artifactSha256) {
        throw new ConflictException('Deployment ID already belongs to a different immutable artifact');
      }
      if (['ACTIVE', 'SUPERSEDED', 'RECOVERY_REQUIRED'].includes(existing.status)) {
        return this.publicRelease(existing);
      }
      if (!['PENDING', 'RUNNING', 'FAILED'].includes(existing.status)) {
        return this.publicRelease(existing);
      }
      if (existing.status === 'FAILED') {
        await this.db().collection('deplogramReleases').updateOne(
          { _id: existing._id, partnerId, status: 'FAILED' },
          { $set: { status: 'PENDING', error: null, updatedAt: new Date() } },
        );
      }
      await this.enqueueRelease(String(existing._id), partnerId);
      return this.publicRelease({
        ...existing,
        status: existing.status === 'RUNNING' ? 'RUNNING' : 'PENDING',
      });
    }
    const doc = {
      partnerId,
      deploymentId,
      instanceId: source.instanceId,
      projectId: source.projectId,
      routeLabel: source.routeLabel,
      customDomains: source.customDomains ?? [],
      sourceArtifactFileId: null,
      sourceArtifactSha256: null,
      artifactFileId: source.artifactFileId,
      artifactSha256: source.artifactSha256,
      artifactBytes: source.artifactBytes,
      buildCommand: null,
      rootDirectory: source.rootDirectory ?? '',
      stripTopLevel: false,
      envEnc: source.envEnc,
      startCommand: source.startCommand,
      port: source.port,
      healthPath: source.healthPath,
      status: 'PENDING',
      eventSequence: 2,
      events: [
        { sequence: 1, step: 'clone', state: 'skipped', message: 'Rollback uses a previously stored immutable artifact', at: new Date() },
        { sequence: 2, step: 'install', state: 'skipped', message: 'Rollback restores the built artifact without reinstalling dependencies', at: new Date() },
      ],
      previousRoutes: null,
      previousReleaseId: null,
      previousReleasePort: null,
      candidatePort: null,
      logStreamId: null,
      rollbackOf: String(source._id),
      error: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    const result = await this.db().collection('deplogramReleases').insertOne(doc);
    await this.enqueueRelease(String(result.insertedId), partnerId);
    const instance = await InstanceModel.findOne({ _id: source.instanceId, partnerId, deletedAt: null })
      .select({ hostname: 1 })
      .lean() as any;
    return this.publicRelease({ ...doc, _id: result.insertedId }, this.instanceUrl(instance, source.routeLabel));
  }

  async get(releaseId: string, partnerId: string, ownerUserId?: string) {
    const release = await this.db().collection('deplogramReleases').findOne({
      _id: this.objectId(releaseId),
      partnerId,
    });
    if (!release) throw new NotFoundException('Release not found');
    const [instance, projectRoute] = await Promise.all([
      InstanceModel.findOne({
        _id: release.instanceId,
        partnerId,
        ...(ownerUserId ? { userId: ownerUserId } : {}),
        deletedAt: null,
      }).select({ hostname: 1 }).lean() as any,
      this.getProjectRoute(partnerId, release.projectId),
    ]);
    // Partner IDs are shared across Deplogram workspaces for wholesale
    // billing. A release lookup must therefore fail closed when its instance
    // does not belong to the resolved workspace service principal.
    if (ownerUserId && !instance) throw new NotFoundException('Release not found');
    return this.publicRelease({
      ...release,
      isActive: projectRoute?.activeReleaseId === String(release._id),
    }, this.instanceUrl(instance, projectRoute?.routeLabel ?? release.routeLabel));
  }

  async storedArtifactBytesForOwner(partnerId: string, ownerUserId: string): Promise<number> {
    // Released instances may still own retained build artifacts.
    const instances = await InstanceModel.find({ partnerId, userId: ownerUserId }).select({ _id: 1 }).lean();
    if (instances.length === 0) return 0;

    const [usage] = await this.db().collection('deplogramReleases').aggregate<{ bytes: number }>([
      { $match: { partnerId, instanceId: { $in: instances.map((instance) => String(instance._id)) }, artifactFileId: { $type: 'string' } } },
      // Multiple releases can reference one artifact after a rollback.
      { $group: { _id: '$artifactFileId', size: { $max: '$artifactBytes' } } },
      { $set: { legacyId: { $convert: { input: '$_id', to: 'objectId', onError: null } } } },
      { $lookup: { from: `${this.bucketName}.files`, localField: 'legacyId', foreignField: '_id', as: 'file' } },
      { $group: { _id: null, bytes: { $sum: {
        $cond: [
          { $eq: ['$legacyId', null] },
          '$size',
          { $ifNull: [{ $arrayElemAt: ['$file.length', 0] }, 0] },
        ],
      } } } },
    ]).toArray();
    return usage?.bytes ?? 0;
  }

  async hasStoredArtifacts(instanceId: string): Promise<boolean> {
    const release = await this.db().collection('deplogramReleases').findOne({
      instanceId,
      $or: [{ artifactFileId: { $type: 'string' } }, { sourceArtifactFileId: { $type: 'string' } }],
    }, { projection: { _id: 1 } });
    return Boolean(release);
  }

  async getArtifact(release: any): Promise<Buffer> {
    if (!release.artifactFileId || !release.artifactSha256) {
      throw new Error('A built immutable release artifact is not available');
    }
    return this.readVerifiedArtifact(release.artifactFileId, release.artifactSha256, release.instanceId, release.partnerId);
  }

  async getSourceArtifact(release: any): Promise<Buffer> {
    if (!release.sourceArtifactFileId || !release.sourceArtifactSha256) {
      throw new Error('Source artifact is not available for this release');
    }
    return this.readVerifiedArtifact(release.sourceArtifactFileId, release.sourceArtifactSha256, release.instanceId, release.partnerId);
  }

  private async readVerifiedArtifact(fileId: string, expectedSha256: string, instanceId: string, partnerId: string): Promise<Buffer> {
    let buffer: Buffer;
    if (fileId.startsWith('cluster:')) {
      buffer = await (await this.artifactStore(instanceId, partnerId)).get(fileId.slice('cluster:'.length));
    } else {
      const id = this.objectId(fileId);
      const file = await this.db().collection(`${this.bucketName}.files`).findOne(
        { _id: id },
        { projection: { 'metadata.clusterObjectKey': 1 } },
      );
      if (typeof file?.metadata?.clusterObjectKey === 'string') {
        buffer = await (await this.artifactStore(instanceId, partnerId)).get(file.metadata.clusterObjectKey);
      } else {
        const stream = this.bucket().openDownloadStream(id);
        const chunks: Buffer[] = [];
        for await (const chunk of stream) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        buffer = Buffer.concat(chunks);
      }
    }
    const actualSha = createHash('sha256').update(buffer).digest('hex');
    if (actualSha !== expectedSha256) throw new Error('Stored release artifact failed SHA-256 verification');
    return buffer;
  }

  private artifactKey(partnerId: string, deploymentId: string, kind: 'source' | 'release'): string {
    const owner = createHash('sha256').update(partnerId).digest('hex');
    const deployment = createHash('sha256').update(deploymentId).digest('hex');
    return `artifacts/${owner}/${deployment}/${kind}.tar.gz`;
  }

  private legacyArtifact(partnerId: string, deploymentId: string, kind: 'source' | 'release') {
    return this.db().collection(`${this.bucketName}.files`).findOne({
      'metadata.partnerId': partnerId,
      'metadata.deploymentId': deploymentId,
      'metadata.artifactKind': kind,
      'metadata.immutable': true,
    });
  }

  private artifactStore(instanceId: string, partnerId: string) {
    return clusterStorageForInstance(instanceId, 'CLUSTER_ARTIFACT_BUCKET', { partnerId });
  }

  private async putImmutableArtifact(store: ClusterObjectStore, key: string, buffer: Buffer, checksum: string): Promise<string> {
    let conflict: ObjectStoreError | undefined;
    try {
      await store.put(key, buffer, checksum);
    } catch (error) {
      if (!(error instanceof ObjectStoreError) || ![409, 412].includes(error.status)) throw error;
      conflict = error;
    }
    const stored = await store.head(key);
    if (!stored) throw conflict ?? new Error('Stored build artifact could not be confirmed.');
    if (stored.checksum !== checksum || stored.size !== buffer.length) {
      if (conflict) throw new ConflictException('A different immutable artifact already exists for this deployment');
      throw new Error('Stored build artifact size or checksum metadata did not match.');
    }
    return `cluster:${key}`;
  }

  private async storeSourceArtifact(
    partnerId: string,
    deploymentId: string,
    instanceId: string,
    buffer: Buffer,
    sha256: string,
  ): Promise<string> {
    const legacy = await this.legacyArtifact(partnerId, deploymentId, 'source');
    if (legacy) {
      if (legacy.metadata?.sha256 !== sha256) {
        throw new ConflictException('A different immutable source artifact already exists for this deployment');
      }
      await this.readVerifiedArtifact(String(legacy._id), sha256, instanceId, partnerId);
      return String(legacy._id);
    }
    return this.putImmutableArtifact(await this.artifactStore(instanceId, partnerId), this.artifactKey(partnerId, deploymentId, 'source'), buffer, sha256);
  }

  async findStoredBuiltArtifact(release: any, partnerId: string): Promise<{
    artifactFileId: string;
    artifactSha256: string;
    artifactBytes: number;
  } | null> {
    const legacy = await this.legacyArtifact(partnerId, release.deploymentId, 'release');
    const key = this.artifactKey(partnerId, release.deploymentId, 'release');
    const stored = legacy ? undefined : await (await this.artifactStore(release.instanceId, partnerId)).head(key);
    if (!legacy && !stored) return null;
    const artifactFileId = legacy ? String(legacy._id) : `cluster:${key}`;
    const artifactSha256 = String(legacy?.metadata?.sha256 ?? stored?.checksum ?? '');
    if (!/^[a-f0-9]{64}$/i.test(artifactSha256)) {
      throw new Error('Stored built artifact is missing its SHA-256 metadata');
    }
    const verified = await this.readVerifiedArtifact(artifactFileId, artifactSha256, release.instanceId, partnerId);
    const artifact = { artifactFileId, artifactSha256, artifactBytes: verified.length };
    await this.update(String(release._id), partnerId, artifact);
    return artifact;
  }

  /** Copy a verified stored archive into the guest's staging path. Legacy GridFS
   * snapshots still use the existing verified buffer path. */
  async restoreReleaseArtifactOnGuest(release: any, built: boolean, archivePath: string, ssh: SshSession) {
    const fileId = built ? release.artifactFileId : release.sourceArtifactFileId;
    const checksum = built ? release.artifactSha256 : release.sourceArtifactSha256;
    if (typeof fileId === 'string' && fileId.startsWith('cluster:')) {
      const key = fileId.slice('cluster:'.length);
      const owner = createHash('sha256').update(String(release.partnerId)).digest('hex');
      if (!/^artifacts\/[a-f0-9]{64}\/[a-f0-9]{64}\/(source|release)\.tar\.gz$/.test(key) ||
          !key.startsWith(`artifacts/${owner}/`) || !key.endsWith(built ? '/release.tar.gz' : '/source.tar.gz')) {
        throw new Error('Invalid stored release artifact key');
      }
      const sourcePath = `/opt/nairacloud/storage/CLUSTER_ARTIFACT_BUCKET/${key}`;
      const command = guestArtifactRestoreCommand(sourcePath, archivePath, checksum, built ? 512 * 1024 * 1024 : MAX_ARTIFACT_BYTES);
      const result = await ssh.exec(command, 120_000, { enableGroqObserver: false });
      if (result.code !== 0) throw new Error('Stored release artifact failed guest checksum or size verification');
      return;
    }
    const artifact = built ? await this.getArtifact(release) : await this.getSourceArtifact(release);
    await ssh.writeFile(archivePath, artifact);
  }

  /** Store the immutable archive on its own guest, eliminating the SSH round trip. */
  async storeBuiltArtifactOnGuest(release: any, partnerId: string, archivePath: string, ssh: SshSession) {
    // Keep compatibility with releases originally persisted in legacy GridFS.
    if (await this.legacyArtifact(partnerId, release.deploymentId, 'release')) {
      return this.storeBuiltArtifact(release, partnerId, await ssh.readFile(archivePath));
    }
    const key = this.artifactKey(partnerId, release.deploymentId, 'release');
    const destination = `/opt/nairacloud/storage/CLUSTER_ARTIFACT_BUCKET/${key}`;
    const committed = await ssh.exec(guestArtifactCommitCommand(archivePath, destination), 120_000, { enableGroqObserver: false });
    if (committed.code !== 0) throw new Error('Could not commit immutable built artifact on the guest');
    const artifact = { artifactFileId: `cluster:${key}`, ...parseGuestArtifactCommit(committed.out) };
    await this.update(String(release._id), partnerId, artifact);
    return artifact;
  }

  async storeBuiltArtifact(
    release: any,
    partnerId: string,
    buffer: Buffer,
  ): Promise<{ artifactFileId: string; artifactSha256: string; artifactBytes: number }> {
    if (!buffer.length || buffer.length > 512 * 1024 * 1024) {
      throw new Error('Built release artifact must be between 1 byte and 512 MiB');
    }
    const artifactSha256 = createHash('sha256').update(buffer).digest('hex');
    const legacy = await this.legacyArtifact(partnerId, release.deploymentId, 'release');
    if (legacy && legacy.metadata?.sha256 !== artifactSha256) {
      throw new ConflictException('A different immutable built artifact already exists for this deployment');
    }
    const artifactFileId = legacy
      ? String(legacy._id)
      : await this.putImmutableArtifact(await this.artifactStore(release.instanceId, partnerId), this.artifactKey(partnerId, release.deploymentId, 'release'), buffer, artifactSha256);
    const artifact = { artifactFileId, artifactSha256, artifactBytes: buffer.length };
    await this.update(String(release._id), partnerId, artifact);
    return artifact;
  }

  /**
   * Reconcile release records whose insert committed but whose queue publish
   * did not. A grace period avoids racing the normal submit() enqueue path.
   * Dispatch is idempotent: the deterministic BullMQ job ID deduplicates
   * waiting/active work and safely replaces terminal jobs.
   */
  async recoverPendingReleases(limit = 100): Promise<{ scanned: number; dispatched: number }> {
    const cutoff = new Date(Date.now() - 30_000);
    const pending = await this.db().collection('deplogramReleases')
      .find({ status: 'PENDING', createdAt: { $lte: cutoff } })
      .sort({ createdAt: 1 })
      .limit(Math.max(1, Math.min(limit, 500)))
      .project({ _id: 1, partnerId: 1 })
      .toArray();

    let dispatched = 0;
    for (const release of pending) {
      if (!release._id || typeof release.partnerId !== 'string' || !release.partnerId) continue;
      await this.enqueueRelease(String(release._id), release.partnerId);
      dispatched += 1;
    }
    return { scanned: pending.length, dispatched };
  }

  /**
   * Reconcile old RUNNING releases without replaying deployment side effects.
   * The active-release pointer is committed only after the edge accepts routes.
   * If it does not match, this adapter cannot read back edge routes or guest
   * processes, so the only safe action is to require operator recovery.
   */
  async reconcileRunningReleases(
    limit = 100,
    staleAfterMs = 10 * 60_000,
  ): Promise<{ scanned: number; activated: number; recoveryRequired: number }> {
    const cutoff = new Date(Date.now() - Math.max(60_000, staleAfterMs));
    const collection = this.db().collection('deplogramReleases');
    const candidates = await collection
      .find({ status: 'RUNNING', updatedAt: { $lte: cutoff } })
      .sort({ updatedAt: 1, _id: 1 })
      .limit(Math.max(1, Math.min(limit, 500)))
      .project({
        _id: 1, partnerId: 1, projectId: 1, instanceId: 1,
        routeLabel: 1, candidatePort: 1, previousReleaseId: 1, activatedAt: 1,
      })
      .toArray();

    let activated = 0;
    let recoveryRequired = 0;
    for (const release of candidates) {
      if (!release._id || typeof release.partnerId !== 'string' || !release.partnerId) continue;
      const releaseId = String(release._id);
      const [instance, projectRoute] = await Promise.all([
        InstanceModel.findOne({
          _id: release.instanceId,
          partnerId: release.partnerId,
          deletedAt: null,
        }).select({
          _id: 1, status: 1, routes: 1, deplogramPendingReleaseId: 1,
        }).lean() as any,
        this.getProjectRoute(release.partnerId, String(release.projectId)),
      ]);

      const routeLabel = String(release.routeLabel || projectRoute?.routeLabel || '');
      const routed = Array.isArray(instance?.routes)
        ? instance.routes.find((route: any) => route?.label === routeLabel)
        : null;
      const routeCommitted = Boolean(
        instance?.status === 'RUNNING' &&
        routed &&
        Number(routed.originPort) === Number(release.candidatePort),
      );

      // The route table is the durable per-project production state. This
      // remains correct even when another project's deployment was the last
      // one to update the legacy instance-wide active-release pointer.
      if (
        routeCommitted &&
        projectRoute?.pendingReleaseId === releaseId &&
        Number(projectRoute.pendingPort) === Number(release.candidatePort)
      ) {
        await this.activateProjectRoute(
          release.partnerId,
          String(release.projectId),
          releaseId,
          Number(release.candidatePort),
        );
      }
      const activeRoute = routeCommitted && (
        projectRoute?.activeReleaseId === releaseId ||
        projectRoute?.pendingReleaseId === releaseId
      );

      if (instance?.status === 'RUNNING' && activeRoute) {
        const finalized = await collection.updateOne(
          { _id: release._id, partnerId: release.partnerId, status: 'RUNNING', updatedAt: { $lte: cutoff } },
          { $set: {
            status: 'ACTIVE',
            activatedAt: release.activatedAt ?? new Date(),
            error: null,
            recoveryState: 'RECONCILED_ACTIVE',
            recoveryCheckedAt: new Date(),
            updatedAt: new Date(),
          } },
        );
        if (finalized.modifiedCount > 0) {
          activated += 1;
          if (instance.deplogramPendingReleaseId === releaseId) {
            await InstanceModel.updateOne(
              { _id: instance._id, partnerId: release.partnerId, deplogramPendingReleaseId: releaseId },
              { $set: { deplogramPendingReleaseId: null, updatedAt: new Date() } },
            );
          }
          await this.recordEvent(releaseId, release.partnerId, {
            step: 'deploy',
            state: 'succeeded',
            message: 'Recovery finalized the project release because its route table points to the healthy candidate',
          });
          if (release.previousReleaseId) {
            await collection.updateOne(
              { _id: this.objectId(String(release.previousReleaseId)), partnerId: release.partnerId, status: 'ACTIVE' },
              { $set: { status: 'SUPERSEDED', supersededAt: new Date(), updatedAt: new Date() } },
            );
          }
        }
        continue;
      }

      const reason = !instance
        ? 'Target cluster is missing or no longer belongs to this workspace'
        : instance.status !== 'RUNNING'
          ? 'Target cluster is not running; runtime and edge state cannot be verified'
          : 'The project route table does not confirm that the candidate was activated; automatic replay is unsafe';
      const quarantined = await collection.updateOne(
        { _id: release._id, partnerId: release.partnerId, status: 'RUNNING', updatedAt: { $lte: cutoff } },
        { $set: {
          status: 'RECOVERY_REQUIRED',
          recoveryState: 'MANUAL_REVIEW',
          recoveryReason: reason,
          recoveryCheckedAt: new Date(),
          error: reason,
          updatedAt: new Date(),
        } },
      );
      if (quarantined.modifiedCount > 0) {
        recoveryRequired += 1;
        await this.recordEvent(releaseId, release.partnerId, {
          step: 'deploy',
          state: 'failed',
          message: `Automatic recovery stopped safely: ${reason}`,
        });
      }
    }
    return { scanned: candidates.length, activated, recoveryRequired };
  }

  /** Refresh the lease while a worker is actively processing a release. */
  async touchRunningHeartbeat(releaseId: string, partnerId: string): Promise<void> {
    await this.db().collection('deplogramReleases').updateOne(
      { _id: this.objectId(releaseId), partnerId, status: 'RUNNING' },
      { $set: { updatedAt: new Date() } },
    );
  }

  async findForWorker(releaseId: string, partnerId: string) {
    const release = await this.db().collection('deplogramReleases').findOne({
      _id: this.objectId(releaseId),
      partnerId,
    });
    if (!release) throw new NotFoundException('Release not found');
    return release;
  }

  async getLogStreamId(releaseId: string, partnerId: string): Promise<string | null> {
    const release = await this.db().collection('deplogramReleases').findOne(
      { _id: this.objectId(releaseId), partnerId },
      { projection: { logStreamId: 1 } },
    );
    return typeof release?.logStreamId === 'string' ? release.logStreamId : null;
  }

  async update(releaseId: string, partnerId: string, updates: Record<string, unknown>) {
    await this.db().collection('deplogramReleases').updateOne(
      { _id: this.objectId(releaseId), partnerId },
      { $set: { ...updates, updatedAt: new Date() } },
    );
  }

  private validate(input: SubmitReleaseInput): void {
    if (!RELEASE_ID_RE.test(input.deploymentId)) throw new ConflictException('Invalid deployment ID');
    if (!input.instanceId || input.instanceId.length > 128) throw new ConflictException('Invalid instance ID');
    if (!input.projectId || input.projectId.length > 128) throw new ConflictException('Invalid Deplogram project ID');
    if (!SHA256_RE.test(input.sha256)) throw new ConflictException('SHA-256 must be a 64-character hex digest');
    const { artifactBase64 } = input;
    if (artifactBase64 && (
      artifactBase64.length > Math.ceil(MAX_ARTIFACT_BYTES / 3) * 4 ||
      artifactBase64.length % 4 !== 0 ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(artifactBase64)
    )) {
      throw new ConflictException('Artifact must be valid base64 and must not exceed 25 MiB');
    }
    if (!input.startCommand || input.startCommand.length > 1000) throw new ConflictException('Invalid start command');
    const env = input.env ?? {};
    if (!env || typeof env !== 'object' || Array.isArray(env) || Object.keys(env).length > 200) {
      throw new ConflictException('Environment must be an object with at most 200 variables');
    }
    for (const [key, value] of Object.entries(env)) {
      if (!/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(key) || typeof value !== 'string' || value.length > 16_384 || value.includes('\0')) {
        throw new ConflictException(`Invalid environment variable: ${key}`);
      }
    }
    if (input.installCommand && input.installCommand.length > 2000) throw new ConflictException('Install command is too long');
    if (input.buildCommand && input.buildCommand.length > 2000) throw new ConflictException('Build command is too long');
    if (input.outputDirectory && (
      input.outputDirectory.length > 256 || input.outputDirectory.startsWith('/') ||
      input.outputDirectory.split(/[\\/]/).some((part) => part === '..' || part === '.' || !/^[A-Za-z0-9._-]+$/.test(part))
    )) throw new ConflictException('Output directory must be a safe relative path');
    if (input.rootDirectory && (
      input.rootDirectory.length > 256 ||
      input.rootDirectory.startsWith('/') ||
      input.rootDirectory.split(/[\\/]/).some((part) => part === '..' || part === '.')
    )) throw new ConflictException('Root directory must be a safe relative path');
    if (!Number.isInteger(input.port) || input.port < 1 || input.port > 65535) {
      throw new ConflictException('Application port must be between 1024 and 65535');
    }
    const path = input.healthPath ?? '/';
    if (!path.startsWith('/') || path.length > 256 || /[\r\n]/.test(path)) {
      throw new ConflictException('Health path must be a local absolute path');
    }
    if (input.customDomains !== undefined && (
      !Array.isArray(input.customDomains) ||
      input.customDomains.length > 20 ||
      input.customDomains.some((domain) => typeof domain !== 'string' || domain.length > 253 || !/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i.test(domain.trim()))
    )) {
      throw new ConflictException('Custom domains must contain at most 20 valid hostnames');
    }
  }

  private objectId(value: string): ObjectId {
    if (!ObjectId.isValid(value)) throw new NotFoundException('Release not found');
    return new ObjectId(value);
  }

  private instanceUrl(instance: any, routeLabel?: string): string | null {
    const hostname = String(instance?.hostname ?? '').trim().toLowerCase();
    if (!hostname || !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(hostname)) return null;
    const label = String(routeLabel ?? 'web').trim().toLowerCase();
    if (!/^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/.test(label)) return null;
    const host = label === 'web' ? hostname : `${label}-${hostname}`;
    if (host.length > 63) return null;
    return `https://${host}.nairacloud.xyz`;
  }

  async recordEvent(
    releaseId: string,
    partnerId: string,
    event: { step: 'clone' | 'install' | 'build' | 'deploy' | 'runtime'; state: 'running' | 'succeeded' | 'failed' | 'skipped'; message: string },
  ): Promise<void> {
    const collection = this.db().collection('deplogramReleases');
    const sequence = { $add: [{ $ifNull: ['$eventSequence', 0] }, 1] };
    const result = await collection.updateOne(
      { _id: this.objectId(releaseId), partnerId },
      [{
        $set: {
          eventSequence: sequence,
          updatedAt: '$NOW',
          events: {
            $slice: [
              {
                $concatArrays: [
                  { $ifNull: ['$events', []] },
                  [{
                    sequence,
                    step: { $literal: event.step },
                    state: { $literal: event.state },
                    message: { $literal: event.message.slice(0, 500) },
                    at: '$NOW',
                  }],
                ],
              },
              -250,
            ],
          },
        },
      }],
    );
    if (result.matchedCount === 0) throw new NotFoundException('Release not found');
  }

  private publicRelease(release: any, url: string | null = null) {
    return {
      id: String(release._id),
      deploymentId: release.deploymentId,
      instanceId: release.instanceId,
      routeLabel: release.routeLabel ?? null,
      url,
      artifactSha256: release.artifactSha256 ?? release.sourceArtifactSha256 ?? null,
      artifactBytes: release.artifactBytes ?? null,
      status: release.status,
      isActive: release.isActive === true,
      error: release.error ?? null,
      recoveryState: release.recoveryState ?? null,
      recoveryReason: release.recoveryReason ?? null,
      recoveryCheckedAt: release.recoveryCheckedAt ?? null,
      events: Array.isArray(release.events) ? [...release.events].sort((a: any, b: any) => a.sequence - b.sequence).map((event: any) => ({
        sequence: Number(event.sequence),
        step: event.step,
        state: event.state,
        message: String(event.message ?? ''),
        at: event.at instanceof Date ? event.at.toISOString() : new Date(event.at).toISOString(),
      })) : [],
      createdAt: release.createdAt,
      updatedAt: release.updatedAt,
    };
  }
}
