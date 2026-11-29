import { Injectable, Logger, StreamableFile } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { createReadStream, createWriteStream, existsSync, unlinkSync } from 'fs';
import { spawn } from 'child_process';
import { createHash } from 'crypto';
import { Transform } from 'stream';
import { pipeline } from 'stream/promises';
import {
  AppError,
  AUTO_BACKUP_PRICE_NGN,
  JOBS,
  MAX_AUTO_INSTANCE_BACKUPS,
  MAX_INSTANCE_BACKUPS,
  QUEUES,
  aes256GcmDecrypt,
} from '@nairacloud/common';
import {
  BackupModel,
  BackupStatus,
  InstanceModel,
  InstanceStatus,
  NodeModel,
  PlanModel,
  Role,
} from '@nairacloud/mongoose';
import {
  backupAbsPath,
  backupFreeBytes,
  backupManifestPath,
  backupRelPath,
  backupRoot,
  ensureBackupDirs,
  fileSize,
  finalizeTemp,
  removeBackupFiles,
  writeManifest,
} from './backup-storage';
import { RealtimePublisher } from '../realtime/realtime.publisher';

const IN_FLIGHT = new Set<string>([
  BackupStatus.PENDING,
  BackupStatus.RUNNING,
  BackupStatus.UPLOADING,
]);

/** Matches agent dockerExtraCaps + platform baseline for DinD restores. */
const DOCKER_CAPS = [
  'CHOWN',
  'DAC_OVERRIDE',
  'FOWNER',
  'FSETID',
  'KILL',
  'SETGID',
  'SETUID',
  'NET_BIND_SERVICE',
  'SYS_CHROOT',
  'AUDIT_WRITE',
  'SETPCAP',
  'SYS_ADMIN',
  'NET_ADMIN',
  'NET_RAW',
  'MKNOD',
  'SETFCAP',
  'SYS_PTRACE',
];
const MINIMAL_CAPS = [
  'CHOWN',
  'DAC_OVERRIDE',
  'FOWNER',
  'FSETID',
  'KILL',
  'SETGID',
  'SETUID',
  'NET_BIND_SERVICE',
  'SYS_CHROOT',
  'AUDIT_WRITE',
  'SETPCAP',
];

type BackupRow = {
  _id?: string;
  id?: string;
  instanceId: string;
  userId?: string;
  organizationId?: string;
  nodeIdAtBackup?: string;
  hostname?: string;
  image?: string;
  status: string;
  trigger?: string;
  bytes?: number;
  sha256?: string;
  relPath?: string;
  absPathHint?: string;
  errorMessage?: string;
  createdAt?: Date;
  startedAt?: Date;
  completedAt?: Date;
};

@Injectable()
export class BackupsService {
  private readonly logger = new Logger(BackupsService.name);

  constructor(
    private readonly config: ConfigService,
    @InjectQueue(QUEUES.BACKUPS) private readonly queue: Queue,
    private readonly realtime: RealtimePublisher,
  ) {}

  private root() {
    return backupRoot(this.config.get<string>('BACKUP_ROOT') || undefined);
  }

  private async requireInstance(userId: string, instanceId: string, role?: string) {
    const instance = (await InstanceModel.findOne({
      _id: instanceId,
      deletedAt: null,
    })) as any;
    if (!instance) throw new AppError('NOT_FOUND', 'Instance not found', 404);
    const admin = role === Role.ADMIN || role === Role.SUPPORT;
    if (!admin && instance.userId !== userId) {
      throw new AppError('FORBIDDEN', 'Not your instance', 403);
    }
    return instance;
  }

  async create(userId: string, instanceId: string, role?: string) {
    const instance = await this.requireInstance(userId, instanceId, role);
    return this.enqueueBackup(instance, 'manual');
  }

  /** Opt in/out of the weekly auto-backup add-on (₦1500/mo, retain 1). */
  async setAutoBackup(userId: string, instanceId: string, enabled: boolean, role?: string) {
    const instance = await this.requireInstance(userId, instanceId, role);
    const updatedAt = new Date();
    await InstanceModel.updateOne(
      { _id: String(instance._id ?? instance.id) },
      { $set: { autoBackupEnabled: enabled, updatedAt } },
    );
    return {
      instanceId: String(instance._id ?? instance.id),
      autoBackupEnabled: enabled,
      priceNgn: AUTO_BACKUP_PRICE_NGN,
      retain: MAX_AUTO_INSTANCE_BACKUPS,
      updatedAt: updatedAt.toISOString(),
    };
  }

  /**
   * Weekly cron: enqueue one auto backup per opted-in instance.
   * Skips inflight / bad state / disk-full without failing the sweep.
   */
  async runAutoBackupSweep(): Promise<number> {
    const rows = (await InstanceModel.find({
      autoBackupEnabled: true,
      deletedAt: null,
      status: { $in: [InstanceStatus.RUNNING, InstanceStatus.STOPPED] },
      nodeId: { $ne: null },
    })) as any[];
    let queued = 0;
    for (const instance of rows) {
      try {
        await this.enqueueBackup(instance, 'auto');
        queued += 1;
      } catch (err) {
        this.logger.warn(
          `auto-backup skip ${String(instance._id ?? instance.id)}: ${
            err instanceof Error ? err.message : err
          }`,
        );
      }
    }
    this.logger.log(`auto-backup sweep queued=${queued} candidates=${rows.length}`);
    return queued;
  }

  private async enqueueBackup(instance: any, trigger: 'manual' | 'auto') {
    if (![InstanceStatus.RUNNING, InstanceStatus.STOPPED].includes(instance.status)) {
      throw new AppError('BAD_STATE', `Cannot backup while instance is ${instance.status}`, 409);
    }
    if (!instance.nodeId) {
      throw new AppError('NOT_PROVISIONED', 'Instance has no node', 409);
    }

    const instanceIdKey = String(instance._id ?? instance.id);
    const inflight = (await BackupModel.findOne({
      instanceId: instanceIdKey,
      status: { $in: [...IN_FLIGHT] },
    }).lean()) as unknown as BackupRow | null;
    if (inflight) {
      throw new AppError('BACKUP_IN_FLIGHT', 'A backup is already running for this instance', 409);
    }

    await this.pruneToMaxBackups(instanceIdKey, trigger);

    const plan = instance.planId
      ? ((await PlanModel.findOne({ _id: instance.planId }).lean()) as unknown as {
          storageGb?: number;
        } | null)
      : null;
    const needGb = Number(plan?.storageGb ?? 20) + 2;
    const free = backupFreeBytes(this.root());
    if (free < needGb * 1024 * 1024 * 1024) {
      throw new AppError(
        'BACKUP_DISK_FULL',
        `Master host needs ~${needGb} GiB free for this backup`,
        507,
      );
    }

    const doc = (await BackupModel.create({
      instanceId: instanceIdKey,
      userId: instance.userId,
      organizationId: instance.organizationId,
      nodeIdAtBackup: instance.nodeId,
      hostname: instance.hostname,
      image: instance.image,
      status: BackupStatus.PENDING,
      trigger,
      updatedAt: new Date(),
    })) as any;
    const backupId = String(doc._id ?? doc.id);

    await this.queue.add(
      JOBS.BACKUP_INSTANCE,
      { backupId },
      { attempts: 2, backoff: { type: 'exponential', delay: 5000 } },
    );

    const lean = typeof doc.toObject === 'function' ? doc.toObject() : (doc as BackupRow);
    return this.toPublic({ ...lean, _id: backupId });
  }

  async list(userId: string, instanceId: string, role?: string) {
    await this.requireInstance(userId, instanceId, role);
    const rows = (await BackupModel.find({ instanceId })
      .sort({ createdAt: -1 })
      .limit(100)
      .lean()) as unknown as BackupRow[];
    return rows.map((r) => this.toPublic(r));
  }

  async get(userId: string, instanceId: string, backupId: string, role?: string) {
    await this.requireInstance(userId, instanceId, role);
    const row = (await BackupModel.findOne({
      _id: backupId,
      instanceId,
    }).lean()) as unknown as BackupRow | null;
    if (!row) throw new AppError('NOT_FOUND', 'Backup not found', 404);
    return this.toPublic(row);
  }

  async download(
    userId: string,
    instanceId: string,
    backupId: string,
    role?: string,
  ): Promise<{ file: StreamableFile; filename: string }> {
    await this.requireInstance(userId, instanceId, role);
    const row = (await BackupModel.findOne({
      _id: backupId,
      instanceId,
    }).lean()) as unknown as BackupRow | null;
    if (!row) throw new AppError('NOT_FOUND', 'Backup not found', 404);
    if (row.status !== BackupStatus.READY || !row.relPath) {
      throw new AppError('BAD_STATE', 'Backup is not ready to download', 409);
    }
    const abs = backupAbsPath(instanceId, backupId, this.root());
    const stream = createReadStream(abs);
    const hostname = row.hostname || instanceId;
    const filename = `${hostname}-${backupId}.tar.gz`;
    return {
      file: new StreamableFile(stream, {
        type: 'application/gzip',
        disposition: `attachment; filename="${filename}"`,
      }),
      filename,
    };
  }

  async remove(userId: string, instanceId: string, backupId: string, role?: string) {
    await this.requireInstance(userId, instanceId, role);
    const row = (await BackupModel.findOne({
      _id: backupId,
      instanceId,
    })) as any;
    if (!row) throw new AppError('NOT_FOUND', 'Backup not found', 404);
    if (IN_FLIGHT.has(String(row.status))) {
      throw new AppError('BAD_STATE', 'Cannot delete a backup that is still running', 409);
    }
    removeBackupFiles(instanceId, backupId, this.root());
    await BackupModel.deleteOne({ _id: backupId });
    return { ok: true };
  }

  /** Queue a restore of a READY backup onto the live guest. */
  async restore(userId: string, instanceId: string, backupId: string, role?: string) {
    const instance = await this.requireInstance(userId, instanceId, role);
    if (
      ![InstanceStatus.RUNNING, InstanceStatus.STOPPED, InstanceStatus.ERROR].includes(
        instance.status,
      )
    ) {
      throw new AppError('BAD_STATE', `Cannot restore while instance is ${instance.status}`, 409);
    }
    const row = (await BackupModel.findOne({
      _id: backupId,
      instanceId,
    }).lean()) as unknown as BackupRow | null;
    if (!row) throw new AppError('NOT_FOUND', 'Backup not found', 404);
    if (row.status !== BackupStatus.READY || !row.relPath) {
      throw new AppError('BAD_STATE', 'Backup is not ready to restore', 409);
    }
    const inflight = (await BackupModel.findOne({
      instanceId,
      status: { $in: [...IN_FLIGHT] },
    }).lean()) as unknown as BackupRow | null;
    if (inflight) {
      throw new AppError('BACKUP_IN_FLIGHT', 'A backup is still running; wait for it', 409);
    }

    await InstanceModel.updateOne(
      { _id: instanceId },
      { $set: { status: InstanceStatus.REBUILDING, updatedAt: new Date() } },
    );
    await this.realtime.instanceStatus(
      instanceId,
      String(instance.userId),
      InstanceStatus.REBUILDING,
    );

    await this.queue.add(JOBS.RESTORE_BACKUP, { backupId, instanceId }, { attempts: 1 });
    return { message: 'Restore queued', id: backupId, instanceId };
  }

  /**
   * Drop oldest READY/FAILED rows for this trigger until under the cap.
   * Manual and auto pools are separate (3 manual + 1 auto).
   */
  private async pruneToMaxBackups(
    instanceId: string,
    trigger: 'manual' | 'auto' = 'manual',
  ): Promise<void> {
    const max = trigger === 'auto' ? MAX_AUTO_INSTANCE_BACKUPS : MAX_INSTANCE_BACKUPS;
    const filter =
      trigger === 'auto'
        ? { instanceId, trigger: 'auto' }
        : { instanceId, trigger: { $ne: 'auto' } };
    const rows = (await BackupModel.find(filter)
      .sort({ createdAt: 1 })
      .lean()) as unknown as BackupRow[];
    let count = rows.length;
    for (const row of rows) {
      if (count < max) break;
      if (IN_FLIGHT.has(row.status)) continue;
      const id = String(row._id ?? row.id);
      removeBackupFiles(instanceId, id, this.root());
      await BackupModel.deleteOne({ _id: id });
      count -= 1;
      this.logger.log(`pruned old ${trigger} backup ${id} for ${instanceId} (max ${max})`);
    }
    if (count >= max) {
      throw new AppError('BACKUP_LIMIT', `Maximum of ${max} ${trigger} backups reached`, 409);
    }
  }

  /**
   * Worker entry: export guest filesystem on the compute node over SSH
   * (`docker export | gzip`) straight onto the master disk, then catalog it.
   * shortcut: SSH pull instead of HTTP upload — nginx body limit cannot fit full guests.
   */
  async runBackupJob(backupId: string): Promise<void> {
    const backup = (await BackupModel.findOne({ _id: backupId })) as any;
    if (!backup) {
      this.logger.warn(`backup job missing catalog row ${backupId}`);
      return;
    }
    const instance = (await InstanceModel.findOne({
      _id: backup.instanceId,
    })) as any;
    const node = instance?.nodeId
      ? ((await NodeModel.findOne({ _id: instance.nodeId }).lean()) as unknown as any)
      : null;
    if (!instance || !node || !node.ip) {
      await BackupModel.updateOne(
        { _id: backupId },
        {
          $set: {
            status: BackupStatus.FAILED,
            errorMessage: 'Instance or node missing',
            updatedAt: new Date(),
            completedAt: new Date(),
          },
        },
      );
      return;
    }

    await BackupModel.updateOne(
      { _id: backupId },
      {
        $set: {
          status: BackupStatus.RUNNING,
          startedAt: new Date(),
          updatedAt: new Date(),
          nodeIdAtBackup: instance.nodeId,
        },
      },
    );

    const root = this.root();
    const instanceId = String(instance._id ?? instance.id);
    ensureBackupDirs(instanceId, root);
    const dest = backupAbsPath(instanceId, backupId, root);
    const temp = `${dest}.partial`;
    const container = `nc-${instanceId}`;

    try {
      await BackupModel.updateOne(
        { _id: backupId },
        { $set: { status: BackupStatus.UPLOADING, updatedAt: new Date() } },
      );

      const encKey = this.config.get<string>('ONBOARD_ENC_KEY') || '';
      if (!encKey || !node.sshPasswordEnc) {
        throw new Error('node ssh credentials missing');
      }
      const password = aes256GcmDecrypt(String(node.sshPasswordEnc), encKey);
      const ip = String(node.ip);

      const out = createWriteStream(temp, { mode: 0o600 });
      const hash = createHash('sha256');
      let bytes = 0;
      const hasher = new Transform({
        transform(chunk, _enc, cb) {
          bytes += chunk.length;
          hash.update(chunk);
          cb(null, chunk);
        },
      });
      const child = spawn(
        '/usr/bin/sshpass',
        [
          '-e',
          'ssh',
          '-o',
          'StrictHostKeyChecking=no',
          '-o',
          'ConnectTimeout=20',
          `root@${ip}`,
          `bash -o pipefail -c 'docker export ${container} | gzip -c'`,
        ],
        {
          env: { ...process.env, SSHPASS: password },
          stdio: ['ignore', 'pipe', 'pipe'],
        },
      );
      let stderr = '';
      child.stderr?.on('data', (c: Buffer) => {
        if (stderr.length < 2000) stderr += c.toString('utf8');
      });
      const exitCode = new Promise<number>((resolve, reject) => {
        child.on('error', reject);
        child.on('close', (code) => resolve(code ?? 1));
      });
      try {
        await pipeline(child.stdout!, hasher, out);
      } catch (pipeErr) {
        child.kill('SIGTERM');
        throw pipeErr;
      }
      const code = await exitCode;
      if (code !== 0) {
        throw new Error((stderr || `ssh/docker export exit ${code}`).slice(0, 500));
      }
      if (bytes === 0) {
        throw new Error('backup archive was empty');
      }

      const sha256 = hash.digest('hex');
      await finalizeTemp(temp, dest);

      const relPath = backupRelPath(instanceId, backupId);
      const manifest = {
        backupId,
        instanceId,
        userId: instance.userId,
        hostname: instance.hostname,
        image: instance.image,
        nodeIdAtBackup: instance.nodeId,
        sha256,
        bytes: fileSize(dest),
        relPath,
        createdAt: new Date().toISOString(),
        trigger: backup.trigger === 'auto' ? 'auto' : 'manual',
      };
      writeManifest(backupManifestPath(instanceId, backupId, root), manifest);

      await BackupModel.updateOne(
        { _id: backupId },
        {
          $set: {
            status: BackupStatus.READY,
            sha256,
            bytes: manifest.bytes,
            relPath,
            absPathHint: dest,
            errorMessage: null,
            completedAt: new Date(),
            updatedAt: new Date(),
          },
        },
      );
      this.logger.log(
        `backup ready ${backupId} instance=${instanceId} bytes=${manifest.bytes} sha256=${sha256.slice(0, 12)}`,
      );
    } catch (err) {
      try {
        removeBackupFiles(instanceId, backupId, root);
      } catch {
        /* ignore */
      }
      try {
        if (existsSync(temp)) unlinkSync(temp);
      } catch {
        /* ignore */
      }
      const message = err instanceof Error ? err.message : String(err);
      await BackupModel.updateOne(
        { _id: backupId },
        {
          $set: {
            status: BackupStatus.FAILED,
            errorMessage: message.slice(0, 1000),
            completedAt: new Date(),
            updatedAt: new Date(),
          },
        },
      );
      this.logger.error(`backup failed ${backupId}: ${message}`);
      throw err;
    }
  }

  /**
   * Restore a READY archive onto the guest: scp to the node, docker import,
   * recreate the container with the same SSH port / plan limits.
   * shortcut: boots sshd -D directly (skips bootstrap entrypoint) so the
   * backed-up filesystem is the source of truth; re-run rebuild for a fresh OS.
   */
  async runRestoreJob(backupId: string, instanceId: string): Promise<void> {
    const backup = (await BackupModel.findOne({
      _id: backupId,
      instanceId,
    }).lean()) as unknown as BackupRow | null;
    const instance = (await InstanceModel.findOne({ _id: instanceId })) as any;
    const node = instance?.nodeId
      ? ((await NodeModel.findOne({ _id: instance.nodeId }).lean()) as unknown as any)
      : null;
    const plan = instance?.planId
      ? ((await PlanModel.findOne({ _id: instance.planId }).lean()) as unknown as any)
      : null;

    const userId = String(instance?.userId || '');
    const failInstance = async (msg: string) => {
      await InstanceModel.updateOne(
        { _id: instanceId },
        {
          $set: {
            status: InstanceStatus.ERROR,
            errorMessage: msg.slice(0, 1000),
            updatedAt: new Date(),
          },
        },
      );
      if (userId) {
        await this.realtime.instanceStatus(instanceId, userId, InstanceStatus.ERROR);
      }
    };

    if (!backup || backup.status !== BackupStatus.READY || !backup.relPath) {
      await failInstance('Backup missing or not READY');
      return;
    }
    if (!instance || !node?.ip || !plan) {
      await failInstance('Instance, node, or plan missing for restore');
      return;
    }

    const encKey = this.config.get<string>('ONBOARD_ENC_KEY') || '';
    if (!encKey || !node.sshPasswordEnc) {
      await failInstance('node ssh credentials missing');
      return;
    }
    const password = aes256GcmDecrypt(String(node.sshPasswordEnc), encKey);
    const ip = String(node.ip);
    const localPath = backupAbsPath(instanceId, backupId, this.root());
    if (!existsSync(localPath)) {
      await failInstance('Backup file missing on master');
      return;
    }

    const remotePath = `/var/lib/nairacloud/tmp/restore-${backupId}.tar.gz`;
    const img = `nairacloud/restore-${instanceId}:${backupId}`;
    const container = `nc-${instanceId}`;
    const hostname = String(instance.hostname || instanceId);
    const sshPort = Number(instance.sshPort || 22000);
    const ramMb = Number(plan.ramMb || 1024);
    const cpu = Number(plan.cpu || 1);
    const storageGb = Number(plan.storageGb || 20);
    const swapMb = ramMb + 2048;
    const dockerPool = node.allowsContainerization === true;
    const caps = dockerPool ? DOCKER_CAPS : MINIMAL_CAPS;
    const capArgs = caps.map((c) => `--cap-add ${c}`).join(' ');
    const dockerExtras = dockerPool
      ? '--security-opt systempaths=unconfined --cgroupns host'
      : '--security-opt no-new-privileges';

    try {
      await this.sshOnNode(ip, password, 'mkdir -p /var/lib/nairacloud/tmp');
      await this.scpToNode(ip, password, localPath, remotePath);

      const script = [
        'set -euo pipefail',
        `docker rm -f ${container} 2>/dev/null || true`,
        `gunzip -c ${remotePath} | docker import --change 'ENTRYPOINT []' --change 'CMD ["/usr/sbin/sshd","-D"]' - ${img}`,
        `docker run -d --name ${container} --hostname ${hostname} --restart unless-stopped --init ` +
          `--memory ${ramMb}m --memory-swap ${swapMb}m --cpus ${cpu.toFixed(2)} --pids-limit 1024 ` +
          `--storage-opt size=${storageGb}g ` +
          `--tmpfs /tmp:rw,exec,nosuid,nodev,mode=1777 ` +
          `--cap-drop ALL ${capArgs} ${dockerExtras} ` +
          `-p ${sshPort}:22 ` +
          `-l nairacloud.instance=${instanceId} ` +
          `-l nairacloud.hostname=${hostname} ` +
          `-l nairacloud.image=${instance.image || 'restored'} ` +
          `-l nairacloud.ram-mb=${ramMb} ` +
          `-l nairacloud.cpu=${cpu} ` +
          `-l nairacloud.storage-gb=${storageGb} ` +
          `-l nairacloud.cap-set=${dockerPool ? 'docker' : 'minimal'} ` +
          `${img}`,
        `docker inspect -f '{{.Id}}' ${container}`,
        `rm -f ${remotePath}`,
      ].join('\n');

      const out = await this.sshOnNode(ip, password, script);
      const externalId = out.trim().split('\n').pop()?.trim() || '';
      if (!externalId || externalId.length < 12) {
        throw new Error(`restore did not return container id: ${out.slice(0, 200)}`);
      }

      // Merge this instance's SSH pin into ports.json — never replace the whole
      // file or other clusters lose their host ports after a restore.
      const mergeScript = [
        'set -euo pipefail',
        'mkdir -p /var/lib/nairacloud',
        "python3 - <<'PY'",
        'import json, os',
        'path = "/var/lib/nairacloud/ports.json"',
        'doc = {"version": 2, "ssh": {}, "extras": {}}',
        'if os.path.exists(path):',
        '    try:',
        '        raw = json.load(open(path))',
        '        if isinstance(raw, dict):',
        '            if raw.get("version") == 2:',
        '                doc["ssh"] = dict(raw.get("ssh") or {})',
        '                doc["extras"] = dict(raw.get("extras") or {})',
        '            else:',
        '                # legacy map[instanceId] -> sshPort',
        '                doc["ssh"] = {k: int(v) for k, v in raw.items() if isinstance(v, int)}',
        '    except Exception:',
        '        pass',
        `doc["ssh"][${JSON.stringify(instanceId)}] = ${sshPort}`,
        'open(path, "w").write(json.dumps(doc))',
        'PY',
      ].join('\n');
      await this.sshOnNode(ip, password, mergeScript);

      await InstanceModel.updateOne(
        { _id: instanceId },
        {
          $set: {
            status: InstanceStatus.RUNNING,
            providerRef: externalId,
            sshPort,
            portMappings: [{ hostPort: sshPort, containerPort: 22 }],
            errorMessage: null,
            updatedAt: new Date(),
          },
        },
      );
      if (userId) {
        await this.realtime.instanceStatus(instanceId, userId, InstanceStatus.RUNNING);
      }
      this.logger.log(
        `restore ready backup=${backupId} instance=${instanceId} ref=${externalId.slice(0, 12)}`,
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.error(`restore failed ${backupId}: ${message}`);
      await failInstance(message);
      throw err;
    }
  }

  private scpToNode(
    ip: string,
    password: string,
    localPath: string,
    remotePath: string,
  ): Promise<void> {
    return new Promise((resolve, reject) => {
      const child = spawn(
        '/usr/bin/sshpass',
        [
          '-e',
          'scp',
          '-o',
          'StrictHostKeyChecking=no',
          '-o',
          'ConnectTimeout=20',
          localPath,
          `root@${ip}:${remotePath}`,
        ],
        { env: { ...process.env, SSHPASS: password }, stdio: ['ignore', 'pipe', 'pipe'] },
      );
      let stderr = '';
      child.stderr?.on('data', (c: Buffer) => {
        if (stderr.length < 2000) stderr += c.toString('utf8');
      });
      child.on('error', reject);
      child.on('close', (code) => {
        if (code === 0) resolve();
        else reject(new Error((stderr || `scp exit ${code}`).slice(0, 500)));
      });
    });
  }

  private sshOnNode(ip: string, password: string, script: string): Promise<string> {
    return new Promise((resolve, reject) => {
      const escaped = script.replace(/'/g, `'\\''`);
      const child = spawn(
        '/usr/bin/sshpass',
        [
          '-e',
          'ssh',
          '-o',
          'StrictHostKeyChecking=no',
          '-o',
          'ConnectTimeout=20',
          `root@${ip}`,
          `bash -c '${escaped}'`,
        ],
        { env: { ...process.env, SSHPASS: password }, stdio: ['ignore', 'pipe', 'pipe'] },
      );
      let stdout = '';
      let stderr = '';
      child.stdout?.on('data', (c: Buffer) => {
        stdout += c.toString('utf8');
      });
      child.stderr?.on('data', (c: Buffer) => {
        if (stderr.length < 4000) stderr += c.toString('utf8');
      });
      child.on('error', reject);
      child.on('close', (code) => {
        if (code === 0) resolve(stdout);
        else reject(new Error((stderr || stdout || `ssh exit ${code}`).slice(0, 800)));
      });
    });
  }

  private toPublic(row: BackupRow) {
    const id = String(row._id ?? row.id);
    return {
      id,
      instanceId: row.instanceId,
      hostname: row.hostname ?? null,
      image: row.image ?? null,
      status: row.status,
      trigger: row.trigger ?? null,
      bytes: row.bytes ?? null,
      sha256: row.sha256 ?? null,
      nodeIdAtBackup: row.nodeIdAtBackup ?? null,
      errorMessage: row.errorMessage ?? null,
      createdAt: row.createdAt ?? null,
      startedAt: row.startedAt ?? null,
      completedAt: row.completedAt ?? null,
      downloadName:
        row.status === BackupStatus.READY ? `${row.hostname || row.instanceId}-${id}.tar.gz` : null,
    };
  }
}
