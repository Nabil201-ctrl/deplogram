import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createWriteStream, promises as fs } from 'fs';
import { join } from 'path';
import { MIGRATION_DEFAULTS } from '@nairacloud/common';
import {
  InstanceModel,
  InstanceStatus,
  MigrationCredentialKind,
  MigrationManifestModel,
  MigrationModel,
  MigrationStage,
  MigrationStatus,
  MigrationTaskStatus,
  NodeModel,
  NodeStatus,
} from '@nairacloud/mongoose';
import { SshTransport } from './ssh-transport';
import { NodeGuest } from './node-guest';
import { loadSourceSecret } from './credentials';
import { failMigration, finishTask, logMigration, setStage, startTask } from './migration-state';
import { assertSafeDestinationPath, assertSafeSourcePath, safeSlug, shQuote } from './remote-paths';
import { resolveSafeSourceHost } from './source-guard';
import type {
  DiscoveredApplication,
  DiscoveredDatabase,
  MigrationManifestData,
} from './migration.types';
import {
  DatabaseConnection,
  databaseContainerName,
  dumpCommand,
  localDatabaseUrl,
  managedDatabaseRunCommand,
  parseDatabaseUrl,
  readEnvValue,
  restoreCommand,
  rewriteEnvValue,
} from './database-transfer';

type DbPlan = {
  database: DiscoveredDatabase;
  conn: DatabaseConnection;
  envFile: string;
  envKey: string;
  dumpPath: string;
};

const ENV_MAX_BYTES = 256 * 1024;

@Injectable()
export class MigrationExecutor {
  private readonly logger = new Logger(MigrationExecutor.name);

  constructor(private readonly config: ConfigService) {}

  private get encKey(): string {
    return this.config.get<string>('ONBOARD_ENC_KEY') || '';
  }

  private get workRoot(): string {
    return this.config.get<string>('MIGRATION_WORK_DIR') || '/tmp/nairacloud-migrations';
  }

  private get maxTransferBytes(): number {
    return (
      this.config.get<number>('MIGRATION_MAX_TRANSFER_BYTES') ?? MIGRATION_DEFAULTS.maxTransferBytes
    );
  }

  async cleanup(migrationId: string): Promise<void> {
    const dir = join(this.workRoot, safeSlug(migrationId));
    try {
      await fs.rm(dir, { recursive: true, force: true });
    } catch (err) {
      this.logger.warn(`failed to clean migration workdir ${dir}: ${(err as Error).message}`);
    }
  }

  async run(migrationId: string): Promise<void> {
    const transport = new SshTransport();
    let userId = '';
    let stage: MigrationStage = MigrationStage.PROVISION_DESTINATION;
    let currentTask: string | undefined;

    try {
      const migration = await MigrationModel.findOne({ _id: migrationId, deletedAt: null });
      if (!migration) throw new Error(`migration ${migrationId} not found`);
      userId = String(migration.userId);
      const manifestDoc = await MigrationManifestModel.findOne({ migrationId });
      if (!manifestDoc) throw new Error('migration manifest missing');
      const manifest = this.manifestData(manifestDoc);
      const instance = await InstanceModel.findOne({
        _id: migration.destinationInstanceId,
        deletedAt: null,
      });
      if (!instance) throw new Error('destination instance not found');
      const node = await NodeModel.findOne({ _id: instance.nodeId });
      if (!node) throw new Error('destination node not found');
      if (node.status !== NodeStatus.ONLINE)
        throw new Error(`destination node ${node.name} is not online`);
      if (instance.status !== InstanceStatus.RUNNING) {
        throw new Error(`destination instance is ${instance.status}; start it before migrating`);
      }

      const apps = this.selectedApps(manifest, migration.selectedApplicationIds ?? []);
      const dbs = this.selectedDbs(manifest, migration.selectedDatabaseIds ?? []);
      if (apps.length === 0 && dbs.length === 0) {
        throw new Error('no applications or databases selected');
      }

      const workDir = join(this.workRoot, safeSlug(migrationId));
      await fs.mkdir(workDir, { recursive: true });

      const kind =
        migration.source.authMethod === 'ssh-password'
          ? MigrationCredentialKind.SSH_PASSWORD
          : MigrationCredentialKind.SSH_KEY;
      const secret = await loadSourceSecret(migrationId, userId, this.encKey, kind);

      if (!migration.source.hostKeyFingerprint) {
        throw new Error(
          'source host key is not confirmed — confirm the fingerprint before executing',
        );
      }
      const allowPrivate = this.config.get<boolean>('MIGRATION_ALLOW_PRIVATE_SOURCE') === true;
      const resolved = await resolveSafeSourceHost(migration.source.host, { allowPrivate });
      await MigrationModel.updateOne(
        { _id: migrationId },
        { $set: { 'source.resolvedIp': resolved.address, updatedAt: new Date() } },
      );
      await transport.connect({
        host: resolved.address,
        port: migration.source.port,
        username: migration.source.username,
        password: secret.password,
        privateKey: secret.privateKey,
        expectedHostKeyFingerprint: migration.source.hostKeyFingerprint,
        allowUnverifiedFirstConnect: false,
        timeoutMs:
          this.config.get<number>('MIGRATION_SSH_TIMEOUT_MS') ?? MIGRATION_DEFAULTS.sshTimeoutMs,
      });
      const guest = new NodeGuest(node, String(instance.id ?? instance._id), this.encKey);

      await MigrationModel.updateOne(
        { _id: migrationId },
        {
          $set: {
            status: MigrationStatus.RUNNING,
            startedAt: migration.startedAt ?? new Date(),
            error: undefined,
            updatedAt: new Date(),
          },
        },
      );
      await setStage(migrationId, MigrationStage.PROVISION_DESTINATION);
      await logMigration(
        migrationId,
        userId,
        MigrationStage.PROVISION_DESTINATION,
        'info',
        `Destination ${instance.hostname ?? instance.id} on ${node.name} is ready.`,
      );
      await logMigration(
        migrationId,
        userId,
        MigrationStage.BACKUP_SOURCE,
        'info',
        'The source is only read during migration; NairaCloud does not modify it and takes no source backup.',
      );

      stage = MigrationStage.TRANSFER_FILES;
      await setStage(migrationId, stage);
      const appDirs = new Map<string, string>();
      for (const app of apps) {
        if (!app.rootPath) {
          throw new Error(`application ${app.name} has no directory`);
        }
        const sourceRoot = assertSafeSourcePath(app.rootPath);
        const destDir = assertSafeDestinationPath(
          `/opt/nairacloud/migrated/${safeSlug(migrationId)}/${safeSlug(app.name)}`,
        );
        appDirs.set(app.id, destDir);

        currentTask = await startTask(migrationId, userId, stage, 'transfer-files', {
          applicationId: app.id,
        });
        try {
          const archivePath = join(workDir, `${safeSlug(app.id)}.tar.gz`);
          await this.archiveSource(transport, sourceRoot, archivePath);
          const stat = await fs.stat(archivePath);
          if (stat.size > this.maxTransferBytes) {
            throw new Error(
              `archive for ${app.name} is ${stat.size} bytes (limit ${this.maxTransferBytes})`,
            );
          }
          await guest.mkdirGuest(destDir);
          await guest.extractArchiveInGuest(destDir, archivePath, this.maxTransferBytes);
          await finishTask(currentTask, MigrationTaskStatus.SUCCEEDED);
          await logMigration(
            migrationId,
            userId,
            stage,
            'info',
            `Transferred ${app.name} (${stat.size} bytes) to ${destDir}.`,
          );
        } catch (err) {
          await finishTask(currentTask, MigrationTaskStatus.FAILED, (err as Error).message);
          throw err;
        } finally {
          currentTask = undefined;
        }
      }

      const dbPlans = await this.transferDatabases(
        migrationId,
        userId,
        transport,
        dbs,
        workDir,
        (s) => {
          stage = s;
        },
      );

      stage = MigrationStage.RESTORE_DATABASES;
      await setStage(migrationId, stage);
      for (const plan of dbPlans) {
        if (plan.conn.engine === 'redis') {
          await guest.execOnNode(managedDatabaseRunCommand(plan.conn, String(instance.id)));
          await logMigration(
            migrationId,
            userId,
            stage,
            'info',
            'Redis cache container created; Redis data is intentionally rebuilt.',
          );
          continue;
        }
        currentTask = await startTask(migrationId, userId, stage, 'restore-database', {
          databaseId: plan.database.id,
        });
        try {
          const container = databaseContainerName(plan.conn, String(instance.id));
          const exists = await guest.execOnNode(
            `docker inspect --format '{{.State.Running}}' ${shQuote(container)} 2>/dev/null || echo missing`,
          );
          if (exists.trim() !== 'true') {
            await guest.execOnNode(managedDatabaseRunCommand(plan.conn, String(instance.id)));
          } else {
            await logMigration(
              migrationId,
              userId,
              stage,
              'warn',
              `Existing ${container} was kept; restoring into it instead of recreating it.`,
            );
          }
          await this.waitForDatabase(guest, plan.conn, String(instance.id));
          await guest.streamFileToNode(
            restoreCommand(plan.conn, String(instance.id)),
            plan.dumpPath,
            this.maxTransferBytes,
            20 * 60_000,
          );
          await finishTask(currentTask, MigrationTaskStatus.SUCCEEDED);
          await logMigration(
            migrationId,
            userId,
            stage,
            'info',
            `Restored ${plan.conn.engine} database ${plan.conn.database}.`,
          );
        } catch (err) {
          await finishTask(currentTask, MigrationTaskStatus.FAILED, (err as Error).message);
          throw err;
        } finally {
          currentTask = undefined;
        }
      }

      stage = MigrationStage.RECREATE_ENV;
      await setStage(migrationId, stage);
      await this.recreateEnv(migrationId, userId, transport, guest, apps, dbPlans, appDirs);

      stage = MigrationStage.INSTALL_DEPENDENCIES;
      await setStage(migrationId, stage);
      for (const app of apps) {
        const destDir = appDirs.get(app.id)!;
        currentTask = await startTask(migrationId, userId, stage, 'install-dependencies', {
          applicationId: app.id,
        });
        try {
          await this.installDependencies(guest, app, destDir);
          await finishTask(currentTask, MigrationTaskStatus.SUCCEEDED);
          await logMigration(
            migrationId,
            userId,
            stage,
            'info',
            `Dependencies installed for ${app.name}.`,
          );
        } catch (err) {
          await finishTask(currentTask, MigrationTaskStatus.FAILED, (err as Error).message);
          throw err;
        } finally {
          currentTask = undefined;
        }
      }

      stage = MigrationStage.RECREATE_SERVICES;
      await setStage(migrationId, stage);
      const webApp = apps.find((a) => a.kind !== 'docker' && a.kind !== 'docker-compose');
      for (const app of apps) {
        const destDir = appDirs.get(app.id)!;
        currentTask = await startTask(migrationId, userId, stage, 'recreate-service', {
          applicationId: app.id,
        });
        try {
          await this.startApplication(guest, app, destDir, app.id === webApp?.id);
          await finishTask(currentTask, MigrationTaskStatus.SUCCEEDED);
          await logMigration(migrationId, userId, stage, 'info', `Started ${app.name}.`);
        } catch (err) {
          await finishTask(currentTask, MigrationTaskStatus.FAILED, (err as Error).message);
          throw err;
        } finally {
          currentTask = undefined;
        }
      }

      stage = MigrationStage.CONFIGURE_NETWORKING;
      await setStage(migrationId, stage);
      const domains = [...new Set(apps.flatMap((a) => a.domains))];
      await logMigration(
        migrationId,
        userId,
        stage,
        'info',
        domains.length
          ? `NairaCloud did not change DNS. Point these domains at the destination when you are ready: ${domains.join(', ')}.`
          : 'NairaCloud did not change DNS. Update DNS yourself when you are ready.',
      );

      stage = MigrationStage.HEALTH_CHECKS;
      await setStage(migrationId, stage);
      if (apps.some((a) => a.kind !== 'docker')) {
        await this.healthCheck(guest, apps, appDirs);
      }
      await logMigration(migrationId, userId, stage, 'info', 'Health checks passed.');

      stage = MigrationStage.VERIFICATION;
      await setStage(migrationId, stage, {
        status: MigrationStatus.AWAITING_VERIFICATION,
      });
      await logMigration(
        migrationId,
        userId,
        stage,
        'info',
        'Migration finished copying. Verify the destination before cutover.',
      );
    } catch (err) {
      if (currentTask) {
        await finishTask(currentTask, MigrationTaskStatus.FAILED, (err as Error).message).catch(
          () => undefined,
        );
      }
      await failMigration(
        migrationId,
        stage,
        'MIGRATION_EXECUTION_FAILED',
        (err as Error).message,
        true,
      );
      if (userId) {
        await logMigration(migrationId, userId, stage, 'error', (err as Error).message);
      }
      throw err;
    } finally {
      transport.dispose();
    }
  }

  private manifestData(doc: any): MigrationManifestData {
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
    };
  }

  private selectedApps(manifest: MigrationManifestData, ids: string[]): DiscoveredApplication[] {
    const set = new Set(ids);
    return manifest.applications.filter((a) => set.has(a.id));
  }

  private selectedDbs(manifest: MigrationManifestData, ids: string[]): DiscoveredDatabase[] {
    const set = new Set(ids);
    return manifest.databases.filter((d) => set.has(d.id));
  }

  private async archiveSource(
    transport: SshTransport,
    root: string,
    archivePath: string,
  ): Promise<void> {
    const command =
      `tar -C ${shQuote(root)} -czf - ` +
      `--exclude='./node_modules' --exclude='./.git' --exclude='./vendor' ` +
      `--exclude='./.venv' --exclude='./venv' --exclude='./__pycache__' ` +
      `--exclude='./.next' --exclude='./.turbo' --exclude='./tmp' .`;
    const out = createWriteStream(archivePath, { mode: 0o600 });
    let bytes = 0;
    try {
      const result = await transport.streamExec(command, {
        maxBytes: this.maxTransferBytes,
        timeoutMs: 20 * 60_000,
        onStdout: (chunk) => {
          bytes += chunk.length;
          out.write(chunk);
        },
      });
      if (result.code !== 0) {
        throw new Error(
          `source archive failed (${result.code}): ${result.stderr || result.stdout}`,
        );
      }
    } finally {
      await new Promise<void>((resolve) => out.end(() => resolve()));
    }
    if (bytes === 0) throw new Error('source archive was empty');
  }

  private async transferDatabases(
    migrationId: string,
    userId: string,
    transport: SshTransport,
    dbs: DiscoveredDatabase[],
    workDir: string,
    setCurrentStage: (stage: MigrationStage) => void,
  ): Promise<DbPlan[]> {
    setCurrentStage(MigrationStage.TRANSFER_DATABASES);
    await setStage(migrationId, MigrationStage.TRANSFER_DATABASES);
    const plans: DbPlan[] = [];

    for (const db of dbs) {
      if (db.engine === 'mongodb' || db.engine === 'unknown') {
        throw new Error(`${db.engine} databases are not automated yet`);
      }
      if (db.engine === 'redis') {
        plans.push({
          database: db,
          conn: {
            engine: 'redis',
            host: '127.0.0.1',
            port: 6379,
            username: '',
            password: '',
            database: '0',
          },
          envFile: db.envFile ?? '',
          envKey: db.envKey ?? 'REDIS_URL',
          dumpPath: '',
        });
        continue;
      }
      if (!db.envFile) {
        throw new Error(`connection details for ${db.engine} were not discovered`);
      }
      const content = await this.readRemoteFile(transport, db.envFile, ENV_MAX_BYTES);
      const envKey = db.envKey ?? 'DATABASE_URL';
      const value = readEnvValue(content, envKey);
      if (!value) {
        throw new Error(`${envKey} was not found in ${db.envFile}`);
      }
      const conn = parseDatabaseUrl(value);
      const dumpPath = join(workDir, `${safeSlug(db.id)}.dump`);
      const task = await startTask(
        migrationId,
        userId,
        MigrationStage.TRANSFER_DATABASES,
        'transfer-database',
        { databaseId: db.id },
      );
      try {
        const out = createWriteStream(dumpPath, { mode: 0o600 });
        try {
          const result = await transport.streamExec(dumpCommand(conn), {
            maxBytes: this.maxTransferBytes,
            timeoutMs: 30 * 60_000,
            onStdout: (chunk) => {
              out.write(chunk);
            },
          });
          if (result.code !== 0) {
            throw new Error(
              `database dump failed (${result.code}): ${result.stderr || result.stdout}`,
            );
          }
        } finally {
          await new Promise<void>((resolve) => out.end(() => resolve()));
        }
        const stat = await fs.stat(dumpPath);
        if (stat.size === 0) throw new Error('database dump was empty');
        plans.push({ database: db, conn, envFile: db.envFile, envKey, dumpPath });
        await finishTask(task, MigrationTaskStatus.SUCCEEDED);
        await logMigration(
          migrationId,
          userId,
          MigrationStage.TRANSFER_DATABASES,
          'info',
          `Dumped ${conn.engine} database ${conn.database} (${stat.size} bytes).`,
        );
      } catch (err) {
        await finishTask(task, MigrationTaskStatus.FAILED, (err as Error).message);
        throw err;
      }
    }
    return plans;
  }

  private async recreateEnv(
    migrationId: string,
    userId: string,
    transport: SshTransport,
    guest: NodeGuest,
    apps: DiscoveredApplication[],
    dbPlans: DbPlan[],
    appDirs: Map<string, string>,
  ): Promise<void> {
    const dbByFile = new Map<string, DbPlan[]>();
    for (const plan of dbPlans) {
      if (!plan.envFile) continue;
      const list = dbByFile.get(plan.envFile) ?? [];
      list.push(plan);
      dbByFile.set(plan.envFile, list);
    }

    for (const app of apps) {
      const destDir = appDirs.get(app.id)!;
      const files = app.envFiles ?? [];
      if (files.length === 0) {
        const related = dbPlans.filter((p) => p.envFile && p.envKey);
        if (related.length === 0) continue;
        let content = '';
        for (const plan of related) {
          content = rewriteEnvValue(content, plan.envKey, localDatabaseUrl(plan.conn));
        }
        const destPath = assertSafeDestinationPath(`${destDir}/.env`);
        await guest.mkdirGuest(destDir);
        await guest.writeGuestFile(destPath, content);
        continue;
      }
      for (const envFile of files) {
        const content = await this.readRemoteFile(transport, envFile, ENV_MAX_BYTES);
        let rewritten = content;
        for (const plan of dbByFile.get(envFile) ?? []) {
          rewritten = rewriteEnvValue(rewritten, plan.envKey, localDatabaseUrl(plan.conn));
        }
        if (app.port && app.port !== 80) {
          rewritten = rewriteEnvValue(rewritten, 'PORT', '80');
        }
        const relative = this.relativeEnvPath(envFile, app.rootPath);
        const destPath = assertSafeDestinationPath(`${destDir}/${relative}`);
        const parent = destPath.slice(0, destPath.lastIndexOf('/'));
        await guest.mkdirGuest(parent);
        await guest.writeGuestFile(destPath, rewritten);
      }
    }
    await logMigration(
      migrationId,
      userId,
      MigrationStage.RECREATE_ENV,
      'info',
      'Environment files recreated on the destination (values were never logged).',
    );
  }

  private relativeEnvPath(envFile: string, rootPath?: string): string {
    if (rootPath && (envFile === rootPath || envFile.startsWith(`${rootPath}/`))) {
      return envFile.slice(rootPath.length + 1) || '.env';
    }
    return '.env';
  }

  private async readRemoteFile(
    transport: SshTransport,
    path: string,
    maxBytes: number,
  ): Promise<string> {
    const safe = assertSafeSourcePath(path);
    const sizeRaw = await transport.mustExec(`wc -c < ${shQuote(safe)} 2>/dev/null || echo 0`);
    const size = Number(sizeRaw.trim());
    if (!Number.isFinite(size) || size > maxBytes) {
      throw new Error(`${safe} is too large to read safely`);
    }
    return transport.mustExec(`cat ${shQuote(safe)}`, 60_000);
  }

  private async installDependencies(
    guest: NodeGuest,
    app: DiscoveredApplication,
    destDir: string,
  ): Promise<void> {
    const dir = shQuote(destDir);
    if (app.kind === 'node') {
      await guest.execInGuest(
        `command -v node >/dev/null 2>&1 || { echo 'node is not installed on the destination' >&2; exit 1; }\n` +
          `cd ${dir}\n` +
          `if [ -f pnpm-lock.yaml ] && command -v pnpm >/dev/null 2>&1; then pnpm install --prod --frozen-lockfile\n` +
          `elif [ -f yarn.lock ] && command -v yarn >/dev/null 2>&1; then yarn install --production\n` +
          `elif [ -f package-lock.json ]; then npm ci --omit=dev\n` +
          `else npm install --omit=dev\nfi`,
        20 * 60_000,
      );
      return;
    }
    if (app.kind === 'python') {
      await guest.execInGuest(
        `command -v python3 >/dev/null 2>&1 || { echo 'python3 is not installed on the destination' >&2; exit 1; }\n` +
          `cd ${dir}\n` +
          `python3 -m venv .venv\n` +
          `.venv/bin/pip install --upgrade pip\n` +
          `.venv/bin/pip install -r requirements.txt`,
        20 * 60_000,
      );
      return;
    }
    if (app.kind === 'php') {
      await guest.execInGuest(
        `command -v composer >/dev/null 2>&1 || { echo 'composer is not installed on the destination' >&2; exit 1; }\n` +
          `cd ${dir} && composer install --no-dev --no-interaction --prefer-dist`,
        20 * 60_000,
      );
      return;
    }
    if (app.kind === 'go') {
      await guest.execInGuest(
        `command -v go >/dev/null 2>&1 || { echo 'go is not installed on the destination' >&2; exit 1; }\n` +
          `cd ${dir} && go build -o app .`,
        20 * 60_000,
      );
      return;
    }
    if (app.kind === 'docker-compose') {
      await guest.execInGuest(
        `command -v docker >/dev/null 2>&1 || { echo 'docker is not available inside the destination' >&2; exit 1; }\n` +
          `cd ${dir} && (docker compose pull && docker compose up -d --build || docker-compose pull && docker-compose up -d --build)`,
        30 * 60_000,
      );
      return;
    }
    throw new Error(`${app.kind} applications are not automated yet`);
  }

  private async startApplication(
    guest: NodeGuest,
    app: DiscoveredApplication,
    destDir: string,
    isWebApp: boolean,
  ): Promise<void> {
    if (app.kind === 'docker-compose') {
      await guest.execInGuest(
        `cd ${shQuote(destDir)} && (docker compose ps || docker-compose ps)`,
        60_000,
      );
      return;
    }
    if (app.kind === 'php') {
      throw new Error(
        'PHP applications need a web server configuration. Migrate PHP apps with Docker Compose or manually.',
      );
    }
    if (app.kind === 'node') {
      const name = safeSlug(app.name);
      const entry = app.entrypoint?.trim();
      const start =
        entry && /^(npm|yarn|pnpm)\b/.test(entry)
          ? `pm2 start ${entry} --name ${shQuote(name)} --cwd ${shQuote(destDir)}`
          : entry && entry.includes(' ')
            ? `pm2 start bash --name ${shQuote(name)} --cwd ${shQuote(destDir)} -- -c ${shQuote(entry)}`
            : entry
              ? `pm2 start ${shQuote(entry)} --name ${shQuote(name)} --cwd ${shQuote(destDir)}`
              : `pm2 start npm --name ${shQuote(name)} -- start`;
      await guest.execInGuest(
        `command -v pm2 >/dev/null 2>&1 || npm install -g pm2\n` +
          `cd ${shQuote(destDir)}\n` +
          `export PATH="$PWD/node_modules/.bin:$PATH"\n` +
          `${isWebApp ? 'PORT=80 ' : ''}${start}\n` +
          `pm2 save`,
        5 * 60_000,
      );
      return;
    }
    if (app.kind === 'python') {
      const name = safeSlug(app.name);
      const entry = app.entrypoint?.trim();
      const run = /gunicorn/.test(entry ?? '')
        ? `${entry} --bind 0.0.0.0:80`
        : /uvicorn/.test(entry ?? '')
          ? `${entry} --host 0.0.0.0 --port 80`
          : `PORT=80 .venv/bin/python ${shQuote(entry || 'app.py')}`;
      await guest.execInGuest(
        `cd ${shQuote(destDir)}\n` +
          `nohup setsid sh -c ${shQuote(run)} > /var/log/nc-migration-${name}.log 2>&1 &\n` +
          `sleep 2`,
        60_000,
      );
      return;
    }
    if (app.kind === 'go') {
      const name = safeSlug(app.name);
      await guest.execInGuest(
        `cd ${shQuote(destDir)}\n` +
          `nohup setsid env PORT=80 ./app > /var/log/nc-migration-${name}.log 2>&1 &\n` +
          `sleep 2`,
        60_000,
      );
      return;
    }
    throw new Error(`${app.kind} applications are not automated yet`);
  }

  private async healthCheck(
    guest: NodeGuest,
    apps: DiscoveredApplication[],
    appDirs: Map<string, string>,
  ): Promise<void> {
    for (const app of apps.filter((a) => a.kind === 'docker-compose')) {
      const destDir = appDirs.get(app.id)!;
      const result = await guest.execInGuest(
        `cd ${shQuote(destDir)} && (docker compose ps --status running 2>/dev/null | tail -n +2 | wc -l || docker-compose ps 2>/dev/null | tail -n +3 | wc -l)`,
        60_000,
      );
      if (Number(result.trim()) < 1) {
        throw new Error(`compose project ${app.name} has no running services`);
      }
    }
    const hasWeb = apps.some((a) => a.kind !== 'docker' && a.kind !== 'docker-compose');
    if (!hasWeb) return;
    await guest.execInGuest(
      `for i in $(seq 1 30); do if bash -c 'exec 3<>/dev/tcp/127.0.0.1/80' 2>/dev/null; then exit 0; fi; sleep 2; done; exit 1`,
      120_000,
    );
  }

  private async waitForDatabase(
    guest: NodeGuest,
    conn: DatabaseConnection,
    instanceId: string,
  ): Promise<void> {
    const container = databaseContainerName(conn, instanceId);
    const check =
      conn.engine === 'postgresql'
        ? `docker exec ${container} pg_isready -U ${shQuote(conn.username)} -d ${shQuote(conn.database)}`
        : `docker exec ${container} mysqladmin ping -h 127.0.0.1 -uroot -p${shQuote(conn.password)} --silent`;
    for (let i = 0; i < 45; i += 1) {
      const res = await guest.execOnNode(
        `${check} >/dev/null 2>&1 && echo ready || echo wait`,
        30_000,
      );
      if (res.trim() === 'ready') return;
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
    throw new Error(`${conn.engine} container did not become ready in time`);
  }
}
