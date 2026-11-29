import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import {
  AppError,
  JOBS,
  MIGRATION_DEFAULTS,
  QUEUES,
  aes256GcmDecrypt,
  aes256GcmEncrypt,
} from '@nairacloud/common';
import {
  InstanceModel,
  MigrationCompatibility,
  MigrationCredentialKind,
  MigrationCredentialModel,
  MigrationLogModel,
  MigrationManifestModel,
  MigrationModel,
  MigrationStage,
  MigrationStatus,
  Role,
} from '@nairacloud/mongoose';
import type { AuthenticatedUser } from '@nairacloud/common';
import { MigrationCompatibilityService } from './compatibility.service';
import { DISCOVERY_SCRIPT, discoveryCommand } from './discovery.script';
import { buildManifest, parseSections } from './manifest.builder';
import { resolveSafeSourceHost, assertValidSshPort } from './source-guard';
import { SshTransport } from './ssh-transport';
import { failMigration, logMigration, redactSecrets, setStage } from './migration-state';
import { MigrationExecutor } from './migration.executor';
import {
  ApproveMigrationDto,
  CreateMigrationDto,
  CutoverMigrationDto,
  MigrationHostKeyConfirmDto,
  VerifyMigrationDto,
} from './dto/migration.dto';
import { wipeSourceCredentials } from './credentials';
import { enrichManifestWithAi } from './ai-enrichment';
import type { MigrationSshLiveEvent } from './ssh-transport';

const ACTIVE_STATUSES = [
  MigrationStatus.DISCOVERING,
  MigrationStatus.ASSESSING,
  MigrationStatus.QUEUED,
  MigrationStatus.RUNNING,
];

@Injectable()
export class MigrationsService {
  private readonly logger = new Logger(MigrationsService.name);

  constructor(
    private readonly config: ConfigService,
    @InjectQueue(QUEUES.MIGRATIONS) private readonly queue: Queue,
    private readonly compatibility: MigrationCompatibilityService,
    private readonly executor: MigrationExecutor,
  ) {}

  private get encKey(): string {
    return this.config.get<string>('ONBOARD_ENC_KEY') || '';
  }

  private get ttlHours(): number {
    return (
      this.config.get<number>('MIGRATION_CREDENTIAL_TTL_HOURS') ??
      MIGRATION_DEFAULTS.credentialTtlHours
    );
  }

  private assertEnabled(): void {
    const enabled = this.config.get<boolean | string>('MIGRATION_ENABLED');
    if (enabled === false || enabled === 'false') {
      throw new AppError('MIGRATION_DISABLED', 'Migrations are temporarily unavailable', 503);
    }
  }

  async create(userId: string, dto: CreateMigrationDto) {
    this.assertEnabled();
    assertValidSshPort(dto.sourcePort ?? 22);
    const resolved = await resolveSafeSourceHost(dto.sourceHost, {
      allowPrivate: this.config.get<boolean>('MIGRATION_ALLOW_PRIVATE_SOURCE') === true,
    });

    const authMethod = dto.authMethod;
    if (authMethod === 'ssh-password' && !dto.password) {
      throw new AppError('MIGRATION_PASSWORD_REQUIRED', 'An SSH password is required', 400);
    }
    if (authMethod === 'ssh-key' && !dto.privateKey) {
      throw new AppError('MIGRATION_PRIVATE_KEY_REQUIRED', 'An SSH private key is required', 400);
    }

    if (dto.destinationInstanceId) {
      await this.requireOwnedInstance(userId, dto.destinationInstanceId);
    }

    const expiresAt = new Date(Date.now() + this.ttlHours * 60 * 60 * 1000);
    const doc = await MigrationModel.create({
      userId,
      name: dto.name?.trim() || undefined,
      source: {
        host: dto.sourceHost.trim(),
        port: dto.sourcePort ?? 22,
        username: dto.username.trim(),
        authMethod,
        label: dto.label?.trim() || undefined,
        hostKeyFingerprint: dto.hostKeyFingerprint?.trim() || undefined,
        hostKeyConfirmedAt: dto.hostKeyFingerprint?.trim() ? new Date() : undefined,
        resolvedIp: resolved.address,
      },
      destinationInstanceId: dto.destinationInstanceId,
      status: MigrationStatus.DRAFT,
      stage: MigrationStage.CONNECT,
      progress: 0,
      updatedAt: new Date(),
    });
    const migrationId = String((doc as any)._id ?? (doc as any).id);

    await MigrationCredentialModel.create({
      migrationId,
      userId,
      kind:
        authMethod === 'ssh-password'
          ? MigrationCredentialKind.SSH_PASSWORD
          : MigrationCredentialKind.SSH_KEY,
      encrypted: this.encrypt({
        password: dto.password,
        privateKey: dto.privateKey,
        passphrase: dto.passphrase,
      }),
      fingerprint: dto.hostKeyFingerprint?.trim() || undefined,
      expiresAt,
      updatedAt: new Date(),
    });

    await logMigration(migrationId, userId, MigrationStage.CONNECT, 'info', 'Migration created.');
    return this.public(await this.load(userId, migrationId));
  }

  async list(userId: string, user: AuthenticatedUser) {
    const isAdmin = user.role === Role.ADMIN || user.role === Role.SUPPORT;
    const rows = await MigrationModel.find({
      ...(isAdmin ? {} : { userId }),
      deletedAt: null,
    })
      .sort({ createdAt: -1 })
      .limit(100)
      .lean();
    return rows.map((row) => this.public(row));
  }

  async get(userId: string, id: string, user: AuthenticatedUser) {
    return this.public(await this.load(userId, id, user));
  }

  async getManifest(userId: string, id: string, user: AuthenticatedUser) {
    await this.load(userId, id, user);
    const manifest = await MigrationManifestModel.findOne({ migrationId: id }).lean();
    if (!manifest) {
      throw new AppError('MIGRATION_MANIFEST_NOT_FOUND', 'Run discovery first', 409);
    }
    return this.publicManifest(manifest);
  }

  /**
   * Customer confirms the SHA256 host-key fingerprint captured on first connect.
   * Discovery will not inventory the host until this pin is set.
   */
  async confirmHostKey(
    userId: string,
    id: string,
    user: AuthenticatedUser,
    dto: MigrationHostKeyConfirmDto,
  ) {
    this.assertEnabled();
    const migration = await this.load(userId, id, user);
    this.assertNotActive(migration);
    const offered = String(dto.fingerprint ?? '')
      .trim()
      .replace(/^SHA256:/, '');
    const pending = String(migration.source?.hostKeyFingerprintPending ?? '')
      .trim()
      .replace(/^SHA256:/, '');
    if (!pending) {
      throw new AppError(
        'MIGRATION_NO_PENDING_HOST_KEY',
        'No pending host key to confirm — run discovery first',
        409,
      );
    }
    if (offered !== pending) {
      throw new AppError(
        'MIGRATION_HOST_KEY_MISMATCH',
        'Fingerprint does not match the pending host key',
        400,
      );
    }
    const confirmedAt = new Date();
    await MigrationModel.updateOne(
      { _id: id },
      {
        $set: {
          'source.hostKeyFingerprint': pending,
          'source.hostKeyConfirmedAt': confirmedAt,
          'source.hostKeyFingerprintPending': undefined,
          updatedAt: confirmedAt,
        },
        $unset: { 'source.hostKeyFingerprintPending': 1 },
      },
    );
    await logMigration(
      id,
      userId,
      MigrationStage.CONNECT,
      'info',
      `Customer confirmed host key SHA256:${pending}.`,
    );
    return this.public(await this.load(userId, id, user));
  }

  async discover(userId: string, id: string, user: AuthenticatedUser) {
    this.assertEnabled();
    const migration = await this.load(userId, id, user);
    this.assertNotActive(migration);
    if (migration.status === MigrationStatus.RUNNING) {
      throw new AppError('MIGRATION_RUNNING', 'Migration is already running', 409);
    }

    await MigrationModel.updateOne(
      { _id: id },
      {
        $set: {
          status: MigrationStatus.DISCOVERING,
          stage: MigrationStage.DISCOVERY,
          error: undefined,
          updatedAt: new Date(),
        },
      },
    );
    await logMigration(id, userId, MigrationStage.DISCOVERY, 'info', 'Discovery queued.');
    await this.queue.add(
      JOBS.MIGRATION_DISCOVER,
      { migrationId: id },
      { attempts: 2, backoff: { type: 'exponential', delay: 5000 } },
    );
    return { id, status: MigrationStatus.DISCOVERING };
  }

  async assess(
    userId: string,
    id: string,
    user: AuthenticatedUser,
    destinationInstanceId?: string,
  ) {
    this.assertEnabled();
    const migration = await this.load(userId, id, user);
    if (
      ![
        MigrationStatus.DISCOVERED,
        MigrationStatus.ASSESSED,
        MigrationStatus.AWAITING_APPROVAL,
      ].includes(migration.status as any)
    ) {
      throw new AppError('MIGRATION_NOT_DISCOVERED', 'Run discovery before assessing', 409);
    }
    const manifestDoc = await MigrationManifestModel.findOne({ migrationId: id }).lean();
    if (!manifestDoc) {
      throw new AppError('MIGRATION_MANIFEST_NOT_FOUND', 'Run discovery first', 409);
    }
    const destination = destinationInstanceId || migration.destinationInstanceId;
    if (destination) await this.requireOwnedInstance(userId, destination);

    await MigrationModel.updateOne(
      { _id: id },
      {
        $set: {
          status: MigrationStatus.ASSESSING,
          stage: MigrationStage.COMPATIBILITY,
          updatedAt: new Date(),
        },
      },
    );
    await logMigration(
      id,
      userId,
      MigrationStage.COMPATIBILITY,
      'info',
      'Compatibility assessment started.',
    );

    try {
      const manifest = this.manifestData(manifestDoc);
      const report = await this.compatibility.assess(userId, manifest, destination);
      await MigrationManifestModel.updateOne(
        { migrationId: id },
        { $set: { compatibility: report, updatedAt: new Date() } },
      );
      await MigrationModel.updateOne(
        { _id: id },
        {
          $set: {
            status: MigrationStatus.ASSESSED,
            stage: MigrationStage.APPROVAL,
            destinationInstanceId: destination,
            warnings: [...new Set([...report.warnings, ...report.blockers])],
            updatedAt: new Date(),
          },
        },
      );
      await logMigration(
        id,
        userId,
        MigrationStage.COMPATIBILITY,
        report.ready ? 'info' : 'warn',
        report.ready
          ? `Assessment complete. ${report.applications.length} application(s), ${report.databases.length} database(s).`
          : `Assessment found blockers: ${report.blockers.join('; ')}`,
      );
      return report;
    } catch (err) {
      await failMigration(
        id,
        MigrationStage.COMPATIBILITY,
        'MIGRATION_ASSESSMENT_FAILED',
        (err as Error).message,
        true,
      );
      throw err;
    }
  }

  async approve(userId: string, id: string, user: AuthenticatedUser, dto: ApproveMigrationDto) {
    this.assertEnabled();
    const migration = await this.load(userId, id, user);
    if (!dto.confirm) {
      throw new AppError(
        'MIGRATION_CONFIRMATION_REQUIRED',
        'Confirm the migration to continue',
        400,
      );
    }
    if (
      ![MigrationStatus.ASSESSED, MigrationStatus.AWAITING_APPROVAL].includes(
        migration.status as any,
      )
    ) {
      throw new AppError('MIGRATION_NOT_ASSESSED', 'Assess the migration before approving', 409);
    }
    const manifestDoc = (await MigrationManifestModel.findOne({ migrationId: id }).lean()) as any;
    if (!manifestDoc) {
      throw new AppError('MIGRATION_MANIFEST_NOT_FOUND', 'Run discovery first', 409);
    }
    const report = manifestDoc.compatibility as any;
    if (!report) {
      throw new AppError('MIGRATION_NOT_ASSESSED', 'Assess the migration before approving', 409);
    }

    const appIds = new Set((manifestDoc.applications ?? []).map((a: any) => String(a.id)));
    const dbIds = new Set((manifestDoc.databases ?? []).map((d: any) => String(d.id)));
    const selectedApps = dto.selectedApplicationIds ?? [];
    const selectedDbs = dto.selectedDatabaseIds ?? [];
    for (const appId of selectedApps) {
      if (!appIds.has(appId)) {
        throw new AppError('MIGRATION_SELECTION_INVALID', `Unknown application ${appId}`, 400);
      }
      const assessment = (report.applications ?? []).find((a: any) => a.applicationId === appId);
      if (
        !assessment ||
        assessment.compatibility === MigrationCompatibility.UNSUPPORTED ||
        assessment.compatibility === MigrationCompatibility.MANUAL
      ) {
        throw new AppError(
          'MIGRATION_SELECTION_UNSUPPORTED',
          `Application ${appId} cannot be migrated automatically`,
          400,
        );
      }
    }
    for (const dbId of selectedDbs) {
      if (!dbIds.has(dbId)) {
        throw new AppError('MIGRATION_SELECTION_INVALID', `Unknown database ${dbId}`, 400);
      }
      const assessment = (report.databases ?? []).find((d: any) => d.databaseId === dbId);
      if (!assessment || assessment.compatibility === MigrationCompatibility.MANUAL) {
        throw new AppError(
          'MIGRATION_SELECTION_UNSUPPORTED',
          `Database ${dbId} requires manual migration`,
          400,
        );
      }
    }
    if (selectedApps.length === 0 && selectedDbs.length === 0) {
      throw new AppError(
        'MIGRATION_SELECTION_EMPTY',
        'Select at least one application or database',
        400,
      );
    }
    const destination = dto.destinationInstanceId || migration.destinationInstanceId;
    if (!destination) {
      throw new AppError('MIGRATION_DESTINATION_REQUIRED', 'Choose a destination instance', 400);
    }
    await this.requireOwnedInstance(userId, destination);

    await MigrationModel.updateOne(
      { _id: id },
      {
        $set: {
          selectedApplicationIds: selectedApps,
          selectedDatabaseIds: selectedDbs,
          destinationInstanceId: destination,
          approvedAt: new Date(),
          status: MigrationStatus.AWAITING_APPROVAL,
          stage: MigrationStage.APPROVAL,
          updatedAt: new Date(),
        },
      },
    );
    await logMigration(
      id,
      userId,
      MigrationStage.APPROVAL,
      'info',
      'Customer approved the migration plan.',
    );
    return this.public(await this.load(userId, id));
  }

  async execute(userId: string, id: string, user: AuthenticatedUser) {
    this.assertEnabled();
    const migration = await this.load(userId, id, user);
    if (!migration.approvedAt) {
      throw new AppError(
        'MIGRATION_NOT_APPROVED',
        'Approve the migration plan before starting',
        409,
      );
    }
    if ([MigrationStatus.QUEUED, MigrationStatus.RUNNING].includes(migration.status as any)) {
      throw new AppError('MIGRATION_ALREADY_RUNNING', 'Migration is already running', 409);
    }
    if (!migration.destinationInstanceId) {
      throw new AppError('MIGRATION_DESTINATION_REQUIRED', 'Choose a destination instance', 400);
    }
    await this.requireOwnedInstance(userId, migration.destinationInstanceId);

    await MigrationModel.updateOne(
      { _id: id },
      {
        $set: {
          status: MigrationStatus.QUEUED,
          stage: MigrationStage.PROVISION_DESTINATION,
          error: undefined,
          startedAt: migration.startedAt ?? new Date(),
          updatedAt: new Date(),
        },
      },
    );
    await logMigration(
      id,
      userId,
      MigrationStage.PROVISION_DESTINATION,
      'info',
      'Migration queued for execution.',
    );
    await this.queue.add(
      JOBS.MIGRATION_EXECUTE,
      { migrationId: id },
      { attempts: 1, removeOnComplete: 200, removeOnFail: 500 },
    );
    return { id, status: MigrationStatus.QUEUED };
  }

  async resume(userId: string, id: string, user: AuthenticatedUser) {
    const migration = await this.load(userId, id, user);
    if (migration.status !== MigrationStatus.FAILED) {
      throw new AppError('MIGRATION_NOT_FAILED', 'Only failed migrations can be resumed', 409);
    }
    if (!migration.error?.retryable) {
      throw new AppError(
        'MIGRATION_NOT_RETRYABLE',
        'This failure needs a change before it can be resumed',
        409,
      );
    }
    return this.execute(userId, id, user);
  }

  async verify(userId: string, id: string, user: AuthenticatedUser, dto: VerifyMigrationDto) {
    const migration = await this.load(userId, id, user);
    if (migration.status !== MigrationStatus.AWAITING_VERIFICATION) {
      throw new AppError('MIGRATION_NOT_READY', 'Migration is not awaiting verification', 409);
    }
    if (!dto.confirmed) {
      await MigrationModel.updateOne(
        { _id: id },
        {
          $set: {
            verification: { confirmed: false, notes: dto.notes, verifiedAt: new Date() },
            updatedAt: new Date(),
          },
        },
      );
      await logMigration(
        id,
        userId,
        MigrationStage.VERIFICATION,
        'warn',
        'Customer reported verification issues.',
      );
      return this.public(await this.load(userId, id));
    }
    await MigrationModel.updateOne(
      { _id: id },
      {
        $set: {
          status: MigrationStatus.CUTOVER_PENDING,
          stage: MigrationStage.CUTOVER,
          verification: { confirmed: true, notes: dto.notes, verifiedAt: new Date() },
          updatedAt: new Date(),
        },
      },
    );
    await logMigration(
      id,
      userId,
      MigrationStage.VERIFICATION,
      'info',
      'Customer verified the migrated workload.',
    );
    return this.public(await this.load(userId, id));
  }

  async cutover(userId: string, id: string, user: AuthenticatedUser, dto: CutoverMigrationDto) {
    const migration = await this.load(userId, id, user);
    if (migration.status !== MigrationStatus.CUTOVER_PENDING) {
      throw new AppError('MIGRATION_NOT_READY', 'Verify the migration before cutover', 409);
    }
    if (!dto.confirm || !dto.dnsChangedByCustomer) {
      throw new AppError(
        'MIGRATION_CONFIRMATION_REQUIRED',
        'Confirm that you changed DNS/traffic yourself before completing cutover',
        400,
      );
    }
    await MigrationModel.updateOne(
      { _id: id },
      {
        $set: {
          status: MigrationStatus.COMPLETED,
          stage: MigrationStage.COMPLETE,
          progress: 100,
          completedAt: new Date(),
          cutover: {
            confirmed: true,
            confirmedAt: new Date(),
            dnsChangedByCustomer: true,
          },
          updatedAt: new Date(),
        },
      },
    );
    await wipeSourceCredentials(id);
    await this.executor.cleanup(id);
    await logMigration(
      id,
      userId,
      MigrationStage.COMPLETE,
      'info',
      'Cutover confirmed by the customer. Source credentials were wiped.',
    );
    return this.public(await this.load(userId, id));
  }

  async logs(userId: string, id: string, user: AuthenticatedUser, limit = 200) {
    await this.load(userId, id, user);
    const rows = await MigrationLogModel.find({ migrationId: id })
      .sort({ createdAt: -1 })
      .limit(Math.min(Math.max(limit, 1), 500))
      .lean();
    return rows.reverse().map((row: any) => ({
      id: String(row._id ?? row.id),
      stage: row.stage ?? null,
      level: row.level,
      message: redactSecrets(row.message ?? ''),
      createdAt: this.iso(row.createdAt) ?? new Date(0).toISOString(),
    }));
  }

  async remove(userId: string, id: string, user: AuthenticatedUser) {
    const migration = await this.load(userId, id, user);
    if (ACTIVE_STATUSES.includes(migration.status as any)) {
      throw new AppError('MIGRATION_ACTIVE', 'Cannot delete a migration while it is running', 409);
    }
    await MigrationModel.updateOne(
      { _id: id },
      { $set: { deletedAt: new Date(), updatedAt: new Date() } },
    );
    await wipeSourceCredentials(id);
    await this.executor.cleanup(id);
    return { ok: true };
  }

  /** Worker entrypoint: run read-only discovery and persist the manifest. */
  async runDiscoveryJob(id: string): Promise<void> {
    const migration = await MigrationModel.findOne({ _id: id, deletedAt: null });
    if (!migration) throw new Error(`migration ${id} not found`);
    const userId = String(migration.userId);
    const transport = new SshTransport();
    try {
      await setStage(id, MigrationStage.DISCOVERY);
      await logMigration(
        id,
        userId,
        MigrationStage.DISCOVERY,
        'info',
        'Connecting to the source server.',
      );

      const kind =
        migration.source.authMethod === 'ssh-password'
          ? MigrationCredentialKind.SSH_PASSWORD
          : MigrationCredentialKind.SSH_KEY;
      const secret = await this.loadSecret(id, userId, kind);

      const allowPrivate = this.config.get<boolean>('MIGRATION_ALLOW_PRIVATE_SOURCE') === true;
      const resolved = await resolveSafeSourceHost(migration.source.host, { allowPrivate });
      await MigrationModel.updateOne(
        { _id: id },
        { $set: { 'source.resolvedIp': resolved.address, updatedAt: new Date() } },
      );

      const pinned = Boolean(migration.source.hostKeyFingerprint);
      await transport.connect({
        host: resolved.address,
        port: migration.source.port,
        username: migration.source.username,
        password: secret.password,
        privateKey: secret.privateKey,
        expectedHostKeyFingerprint: migration.source.hostKeyFingerprint,
        allowUnverifiedFirstConnect: !pinned,
        timeoutMs:
          this.config.get<number>('MIGRATION_SSH_TIMEOUT_MS') ?? MIGRATION_DEFAULTS.sshTimeoutMs,
      });

      const fingerprint = transport.hostKeyFingerprint;
      if (!pinned) {
        // TOFU: capture fingerprint and stop until the customer confirms it.
        await MigrationModel.updateOne(
          { _id: id },
          {
            $set: {
              status: MigrationStatus.DRAFT,
              stage: MigrationStage.CONNECT,
              'source.hostKeyFingerprintPending': fingerprint,
              updatedAt: new Date(),
            },
          },
        );
        await logMigration(
          id,
          userId,
          MigrationStage.CONNECT,
          'warn',
          fingerprint
            ? `Confirm host key fingerprint SHA256:${fingerprint} before discovery continues.`
            : 'Could not capture a host key fingerprint; reconnect and confirm before discovery.',
        );
        transport.dispose();
        return;
      }

      const onLive = async (ev: MigrationSshLiveEvent) => {
        if (ev.kind === 'ai-watching') {
          await logMigration(id, userId, MigrationStage.DISCOVERY, 'info', `AI: ${ev.reason}`);
          return;
        }
        if (ev.kind === 'ai-input') {
          await logMigration(
            id,
            userId,
            MigrationStage.DISCOVERY,
            'info',
            `AI answered SSH prompt (${ev.source}): ${ev.reason}`,
          );
          return;
        }
        if (ev.kind === 'ai-hold') {
          await logMigration(id, userId, MigrationStage.DISCOVERY, 'warn', `AI hold: ${ev.reason}`);
        }
      };

      await logMigration(
        id,
        userId,
        MigrationStage.DISCOVERY,
        'info',
        'Warming SSH login (AI can answer host-key / yes-no prompts).',
      );
      try {
        await transport.warmLogin((ev) => {
          void onLive(ev);
        });
      } catch (warmErr) {
        await logMigration(
          id,
          userId,
          MigrationStage.DISCOVERY,
          'warn',
          `Login warm-up skipped: ${(warmErr as Error).message}`.slice(0, 400),
        );
      }

      await logMigration(
        id,
        userId,
        MigrationStage.DISCOVERY,
        'info',
        'Running read-only inventory.',
      );
      // Keep discovery non-interactive so PTY/AI log noise cannot corrupt section markers.
      const result = await transport.exec(discoveryCommand(DISCOVERY_SCRIPT), 180_000);
      if (result.code !== 0) {
        throw new Error(
          `Discovery script exited with ${result.code}: ${result.stderr || result.stdout}`.slice(
            0,
            1000,
          ),
        );
      }

      const sections = parseSections(result.stdout);
      const missing = ['os', 'runtimes', 'projects'].filter((s) => !(s in sections));
      if (missing.length > 0) {
        throw new Error(`Discovery output was incomplete (missing: ${missing.join(', ')})`);
      }
      let manifest = buildManifest(sections);

      await logMigration(
        id,
        userId,
        MigrationStage.MANIFEST,
        'info',
        'Asking AI to review the inventory and suggest migration notes.',
      );
      const enriched = await enrichManifestWithAi(manifest);
      manifest = enriched.manifest;
      if (enriched.insights) {
        manifest = { ...manifest, aiInsights: enriched.insights };
        await logMigration(
          id,
          userId,
          MigrationStage.MANIFEST,
          'info',
          `AI summary: ${enriched.insights.summary}`.slice(0, 500),
        );
      } else {
        await logMigration(
          id,
          userId,
          MigrationStage.MANIFEST,
          'info',
          'AI enrichment unavailable; continuing with deterministic inventory.',
        );
      }

      await MigrationManifestModel.findOneAndUpdate(
        { migrationId: id },
        {
          $set: {
            userId,
            source: manifest.source,
            runtimes: manifest.runtimes,
            applications: manifest.applications,
            databases: manifest.databases,
            containers: manifest.containers,
            volumes: manifest.volumes,
            networking: manifest.networking,
            cron: manifest.cron,
            requirements: manifest.requirements,
            aiInsights: manifest.aiInsights ?? null,
            warnings: manifest.warnings,
            discoveredAt: new Date(),
            updatedAt: new Date(),
          },
          $setOnInsert: { migrationId: id },
        },
        { upsert: true },
      );

      await MigrationModel.updateOne(
        { _id: id },
        {
          $set: {
            status: MigrationStatus.DISCOVERED,
            stage: MigrationStage.MANIFEST,
            manifestId: id,
            warnings: manifest.warnings,
            updatedAt: new Date(),
          },
        },
      );
      await logMigration(
        id,
        userId,
        MigrationStage.MANIFEST,
        'info',
        `Discovery complete: ${manifest.applications.length} application(s), ${manifest.databases.length} database(s), ${manifest.networking.domains.length} domain(s).`,
      );
      for (const warning of manifest.warnings) {
        await logMigration(id, userId, MigrationStage.MANIFEST, 'warn', warning);
      }
    } catch (err) {
      await failMigration(
        id,
        MigrationStage.DISCOVERY,
        'MIGRATION_DISCOVERY_FAILED',
        (err as Error).message,
        true,
      );
      throw err;
    } finally {
      transport.dispose();
    }
  }

  private async load(userId: string, id: string, user?: AuthenticatedUser) {
    const migration = await MigrationModel.findOne({ _id: id, deletedAt: null });
    if (!migration) throw new AppError('MIGRATION_NOT_FOUND', 'Migration not found', 404);
    const isAdmin = user?.role === Role.ADMIN || user?.role === Role.SUPPORT;
    if (!isAdmin && migration.userId !== userId) {
      throw new AppError('MIGRATION_FORBIDDEN', 'Not your migration', 403);
    }
    return migration;
  }

  private async requireOwnedInstance(userId: string, instanceId: string) {
    const instance = await InstanceModel.findOne({ _id: instanceId, deletedAt: null });
    if (!instance) {
      throw new AppError('MIGRATION_DESTINATION_NOT_FOUND', 'Destination instance not found', 404);
    }
    if (instance.userId !== userId) {
      throw new AppError(
        'MIGRATION_DESTINATION_FORBIDDEN',
        'That destination instance belongs to another account',
        403,
      );
    }
    return instance;
  }

  private assertNotActive(migration: any): void {
    if (ACTIVE_STATUSES.includes(migration.status)) {
      throw new AppError('MIGRATION_ACTIVE', 'Migration is already running', 409);
    }
  }

  private encrypt(secret: { password?: string; privateKey?: string; passphrase?: string }): string {
    if (!this.encKey) {
      throw new AppError(
        'MIGRATION_ENCRYPTION_UNAVAILABLE',
        'Migration credentials cannot be stored until encryption is configured',
        503,
      );
    }
    return aes256GcmEncrypt(JSON.stringify(secret), this.encKey);
  }

  private async loadSecret(
    id: string,
    userId: string,
    kind: MigrationCredentialKind,
  ): Promise<{ password?: string; privateKey?: string; passphrase?: string }> {
    const row = await MigrationCredentialModel.findOne({
      migrationId: id,
      userId,
      kind,
      revokedAt: null,
    });
    if (!row) {
      throw new AppError(
        'MIGRATION_CREDENTIAL_MISSING',
        'Source credentials are no longer available. Re-enter them to continue.',
        409,
      );
    }
    if (row.expiresAt && row.expiresAt.getTime() < Date.now()) {
      throw new AppError(
        'MIGRATION_CREDENTIAL_EXPIRED',
        'Source credentials have expired. Re-enter them to continue.',
        409,
      );
    }
    try {
      const parsed = JSON.parse(aes256GcmDecrypt(String(row.encrypted), this.encKey));
      await MigrationCredentialModel.updateOne(
        { _id: row.id },
        { $set: { lastUsedAt: new Date() }, $inc: { accessCount: 1 } },
      );
      return parsed;
    } catch {
      throw new AppError(
        'MIGRATION_CREDENTIAL_INVALID',
        'Stored source credentials could not be read. Re-enter them to continue.',
        409,
      );
    }
  }

  private manifestData(doc: any) {
    return {
      source: doc.source ?? { disks: [] },
      runtimes: doc.runtimes ?? [],
      applications: doc.applications ?? [],
      databases: doc.databases ?? [],
      containers: doc.containers ?? [],
      volumes: doc.volumes ?? [],
      networking: doc.networking ?? { proxies: [], domains: [], openPorts: [] },
      cron: doc.cron ?? [],
      requirements: doc.requirements ?? {
        cpu: 1,
        ramMb: 512,
        storageGb: 10,
        needsDocker: false,
        needsPrivileged: false,
      },
      warnings: doc.warnings ?? [],
      aiInsights: doc.aiInsights ?? null,
    };
  }

  private publicManifest(doc: any) {
    return {
      id: String(doc._id ?? doc.id),
      migrationId: doc.migrationId,
      ...this.manifestData(doc),
      compatibility: doc.compatibility ?? null,
      discoveredAt: this.iso(doc.discoveredAt),
    };
  }

  private iso(value: unknown): string | null {
    if (!value) return null;
    if (value instanceof Date) return value.toISOString();
    const date = new Date(String(value));
    return Number.isNaN(date.getTime()) ? null : date.toISOString();
  }

  private public(migration: any) {
    const row = typeof migration.toObject === 'function' ? migration.toObject() : migration;
    const verification = row.verification ?? {};
    const cutover = row.cutover ?? {};
    const error = row.error
      ? {
          stage: row.error.stage ?? null,
          code: row.error.code ?? null,
          message: row.error.message ?? null,
          retryable: Boolean(row.error.retryable),
          at: this.iso(row.error.at),
        }
      : null;
    return {
      id: String(row._id ?? row.id),
      name: row.name ?? null,
      source: {
        host: row.source?.host,
        port: row.source?.port,
        username: row.source?.username,
        authMethod: row.source?.authMethod,
        label: row.source?.label ?? null,
        hostKeyFingerprint: row.source?.hostKeyFingerprint ?? null,
        hostKeyFingerprintPending: row.source?.hostKeyFingerprintPending ?? null,
        hostKeyConfirmedAt: this.iso(row.source?.hostKeyConfirmedAt),
        resolvedIp: row.source?.resolvedIp ?? null,
      },
      destinationInstanceId: row.destinationInstanceId ?? null,
      status: row.status,
      stage: row.stage,
      progress: row.progress ?? 0,
      selectedApplicationIds: row.selectedApplicationIds ?? [],
      selectedDatabaseIds: row.selectedDatabaseIds ?? [],
      approvedAt: this.iso(row.approvedAt),
      startedAt: this.iso(row.startedAt),
      completedAt: this.iso(row.completedAt),
      verification: {
        confirmed: Boolean(verification.confirmed),
        notes: verification.notes ?? null,
        verifiedAt: this.iso(verification.verifiedAt),
      },
      cutover: {
        confirmed: Boolean(cutover.confirmed),
        confirmedAt: this.iso(cutover.confirmedAt),
        dnsChangedByCustomer: Boolean(cutover.dnsChangedByCustomer),
      },
      error,
      warnings: row.warnings ?? [],
      createdAt: this.iso(row.createdAt) ?? new Date(0).toISOString(),
      updatedAt: this.iso(row.updatedAt) ?? new Date(0).toISOString(),
    };
  }
}
