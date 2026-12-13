import { Injectable, Logger, StreamableFile } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { createHash } from 'node:crypto';
import { Client, type ClientChannel } from 'ssh2';
import { PassThrough } from 'stream';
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
import { AdapterRegistry } from '@nairacloud/provider-adapter';
import { backupRelPath, nodeBackupPath } from './backup-storage';
import { resolveNodeSshCreds, type NodeSshRecord } from '../nodes/node-ssh-creds';
import { RealtimePublisher } from '../realtime/realtime.publisher';

function shellArg(value: string) {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

type BackupNode = NodeSshRecord & { runtime?: string; sshHostKeyFingerprint?: string };
type BackupConnection = ReturnType<typeof resolveNodeSshCreds> & { hostFingerprints: Set<string> };

const IN_FLIGHT = new Set<string>([
  BackupStatus.PENDING,
  BackupStatus.RUNNING,
  BackupStatus.UPLOADING,
]);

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
    private readonly adapters: AdapterRegistry,
  ) {}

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

    const node = await this.backupNode(String(instance.nodeId));
    this.requireDockerNode(node);
    this.nodeConnection(node);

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

    try {
      await this.queue.add(
        JOBS.BACKUP_INSTANCE,
        { backupId },
        { attempts: 2, backoff: { type: 'exponential', delay: 5000 } },
      );
    } catch (error) {
      await BackupModel.updateOne({ _id: backupId, status: BackupStatus.PENDING }, {
        $set: { status: BackupStatus.FAILED, errorMessage: 'Could not queue backup.', completedAt: new Date() },
      });
      throw error;
    }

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
    const connection = await this.backupLocation(row);
    const archive = nodeBackupPath(instanceId, backupId);
    await this.sshOnNode(connection, `test -s ${archive}`);
    const { client, channel } = await this.nodeCommand(connection, `exec cat -- ${archive}`);
    const stream = new PassThrough();
    channel.pipe(stream, { end: false });
    channel.stderr.resume();
    channel.on('error', (error: Error) => stream.destroy(error));
    channel.on('close', (code: number | undefined) => {
      if (code === 0) stream.end();
      else stream.destroy(new Error('Backup transfer failed.'));
    });
    stream.on('close', () => client.end());
    const hostname = row.hostname || instanceId;
    const filename = `${hostname}-${backupId}.tar.gz`;
    return {
      file: new StreamableFile(stream, {
        type: 'application/gzip',
        length: row.bytes,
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
    await this.removeArchive(row, backupId);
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
    if (String(instance.nodeId) !== row.nodeIdAtBackup) {
      throw new AppError('BACKUP_ON_OTHER_NODE', 'This backup can only be restored on its original cluster node.', 409);
    }
    const connection = await this.backupLocation(row);
    await this.sshOnNode(connection, `test -s ${nodeBackupPath(instanceId, backupId)}`);
    const inflight = (await BackupModel.findOne({
      instanceId,
      status: { $in: [...IN_FLIGHT] },
    }).lean()) as unknown as BackupRow | null;
    if (inflight) {
      throw new AppError('BACKUP_IN_FLIGHT', 'A backup is still running; wait for it', 409);
    }

    const updated = await InstanceModel.updateOne(
      { _id: instanceId, nodeId: row.nodeIdAtBackup, status: instance.status, deletedAt: null },
      { $set: { status: InstanceStatus.REBUILDING, updatedAt: new Date() } },
    );
    if (updated.modifiedCount !== 1) {
      throw new AppError('BAD_STATE', 'Instance changed while preparing restore.', 409);
    }
    try {
      await this.queue.add(JOBS.RESTORE_BACKUP, { backupId, instanceId }, { attempts: 1 });
    } catch (error) {
      await InstanceModel.updateOne(
        { _id: instanceId, nodeId: row.nodeIdAtBackup, status: InstanceStatus.REBUILDING },
        { $set: { status: instance.status, updatedAt: new Date() } },
      );
      throw error;
    }
    await this.realtime.instanceStatus(instanceId, String(instance.userId), InstanceStatus.REBUILDING);
    return { message: 'Restore queued', id: backupId, instanceId };
  }

  /**
   * Retain the newest successful backups after a verified capture.
   * Manual and auto pools are separate (3 manual + 1 auto).
   */
  private async pruneToMaxBackups(
    instanceId: string,
    trigger: 'manual' | 'auto',
    retainedId: string,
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
      if (count <= max) break;
      const id = String(row._id ?? row.id);
      if (id === retainedId || IN_FLIGHT.has(row.status)) continue;
      await this.removeArchive(row, id);
      await BackupModel.deleteOne({ _id: id });
      count -= 1;
      this.logger.log(`pruned old ${trigger} backup ${id} for ${instanceId} (max ${max})`);
    }
  }

  /** Export and verify the archive on the compute node. */
  async runBackupJob(backupId: string): Promise<void> {
    const backup = (await BackupModel.findOne({ _id: backupId })) as any;
    if (!backup) {
      this.logger.warn(`backup job missing catalog row ${backupId}`);
      return;
    }
    if (backup.status === BackupStatus.READY) return;
    const instance = (await InstanceModel.findOne({
      _id: backup.instanceId,
      nodeId: backup.nodeIdAtBackup,
      deletedAt: null,
      status: { $in: [InstanceStatus.RUNNING, InstanceStatus.STOPPED] },
    })) as any;
    const node = instance?.nodeId
      ? ((await NodeModel.findOne({ _id: instance.nodeId }).lean()) as unknown as any)
      : null;
    if (!instance || instance.deletedAt || !node || !node.ip) {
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
        },
      },
    );

    const instanceId = String(instance._id ?? instance.id);
    try {
      this.requireDockerNode(node);
      const connection = this.nodeConnection(node);
      const dest = nodeBackupPath(instanceId, backupId);
      const plan = await PlanModel.findById(instance.planId).lean<{ storageGb?: number } | null>();
      const maxBytes = (Number(plan?.storageGb) + 2) * 1024 ** 3;
      if (!Number.isSafeInteger(maxBytes) || maxBytes <= 2 * 1024 ** 3) {
        throw new Error('The instance has no valid disk allocation for backup.');
      }
      const script = [
        'set -euo pipefail',
        'umask 077',
        `mkdir -p -- ${dest.slice(0, dest.lastIndexOf('/'))}`,
        'exec 9>/var/lib/nairacloud/workspace-backups/.capture.lock',
        'flock -w 300 9',
        `if [ ! -s ${dest} ]; then`,
        `  free=$(df -PB1 -- ${dest.slice(0, dest.lastIndexOf('/'))} | awk 'NR==2 {print $4}')`,
        `  test "$free" -ge ${maxBytes} || { echo "Insufficient cluster storage for backup" >&2; exit 1; }`,
        `  ulimit -f ${maxBytes / 1024}`,
        `  temp=$(mktemp ${dest}.XXXXXX)`,
        `  trap 'rm -f -- "$temp"' EXIT`,
        `  docker export nc-${instanceId} | gzip -c > "$temp"`,
        '  gzip -t -- "$temp"',
        '  sync -f -- "$temp"',
        `  ln -- "$temp" ${dest} || test -s ${dest}`,
        'fi',
        `stat -c '%s' -- ${dest}`,
        `sha256sum -- ${dest}`,
      ].join('\n');
      const output = await this.sshOnNode(connection, script);
      const [size, checksum] = output.trim().split(/\s+/);
      const bytes = Number(size);
      if (!Number.isSafeInteger(bytes) || bytes <= 0 || !/^[a-f0-9]{64}$/.test(checksum ?? '')) {
        throw new Error('Node did not return valid backup metadata.');
      }
      await BackupModel.updateOne(
        { _id: backupId },
        { $set: {
          status: BackupStatus.READY,
          sha256: checksum,
          bytes,
          relPath: `node:${backupRelPath(instanceId, backupId)}`,
          errorMessage: null,
          completedAt: new Date(),
          updatedAt: new Date(),
        }, $unset: { absPathHint: '' } },
      );
      this.logger.log(`backup ready ${backupId} instance=${instanceId} bytes=${bytes}`);
      await this.pruneToMaxBackups(instanceId, backup.trigger === 'auto' ? 'auto' : 'manual', backupId)
        .catch((error: unknown) => this.logger.warn(`Backup retention cleanup failed for ${instanceId}: ${String(error)}`));
    } catch (err) {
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

  /** Restore a verified archive on the compute node that holds it. */
  async runRestoreJob(backupId: string, instanceId: string): Promise<void> {
    const backup = (await BackupModel.findOne({
      _id: backupId,
      instanceId,
    }).lean()) as unknown as BackupRow | null;
    const instance = await InstanceModel.findOne({ _id: instanceId, status: InstanceStatus.REBUILDING, deletedAt: null }) as any;
    const node = instance?.nodeId
      ? ((await NodeModel.findOne({ _id: instance.nodeId }).lean()) as unknown as any)
      : null;
    const userId = String(instance?.userId || '');
    if (!instance) return;
    const restoreFilter = { _id: instanceId, nodeId: instance.nodeId, status: InstanceStatus.REBUILDING, deletedAt: null };
    const failInstance = async (msg: string) => {
      const updated = await InstanceModel.updateOne(
        restoreFilter,
        {
          $set: {
            status: InstanceStatus.ERROR,
            errorMessage: msg.slice(0, 1000),
            updatedAt: new Date(),
          },
        },
      );
      if (userId && updated.modifiedCount === 1) {
        await this.realtime.instanceStatus(instanceId, userId, InstanceStatus.ERROR);
      }
    };

    if (!backup || backup.status !== BackupStatus.READY || !backup.relPath) {
      await failInstance('Backup missing or not READY');
      return;
    }
    if (!instance || !node?.ip || !node.agentUrl || !instance.providerRef) {
      await failInstance('Instance or cluster node agent missing for restore');
      return;
    }

    if (String(instance.nodeId) !== backup.nodeIdAtBackup ||
        backup.relPath !== `node:${backupRelPath(instanceId, backupId)}` ||
        !/^[a-f0-9]{64}$/.test(backup.sha256 ?? '')) {
      await failInstance('Backup archive is not available on the current cluster node.');
      return;
    }
    const remotePath = nodeBackupPath(instanceId, backupId);
    const img = `nairacloud/restore-${instanceId}:${backupId}`;
    try {
      this.requireDockerNode(node);
      const adapter = this.adapters.forNode({
        id: String(instance.nodeId),
        provider: String(node.provider),
        agentUrl: String(node.agentUrl),
        hmacSecret: node.agentHmacSecret
          ? aes256GcmDecrypt(String(node.agentHmacSecret), this.config.getOrThrow<string>('ONBOARD_ENC_KEY'))
          : undefined,
      });
      const capacity = await adapter.getNodeCapacity(String(instance.nodeId));
      if (capacity.workspaceStorageRecovery !== true) {
        throw new AppError('WORKSPACE_RECOVERY_UNAVAILABLE', 'The cluster node must be upgraded before restoring.', 503);
      }
      const connection = this.nodeConnection(node);
      const script = [
        'set -euo pipefail',
        `printf '%s  %s\n' ${backup.sha256} ${remotePath} | sha256sum --check --status`,
        `gunzip -c ${remotePath} | docker import --change 'CMD ["sh","-ec","mkdir -p /run/sshd; exec /usr/sbin/sshd -D"]' - ${img}`,
      ].join('\n');
      await this.sshOnNode(connection, script);
      const restored = await adapter.rebuildInstance({
        instanceId,
        nodeId: String(instance.nodeId),
        provider: String(node.provider),
        externalId: String(instance.providerRef),
      }, img);
      if (!restored.externalId || !restored.sshPort) throw new Error('Node agent returned an incomplete restore result.');

      const updated = await InstanceModel.updateOne(
        restoreFilter,
        {
          $set: {
            status: InstanceStatus.RUNNING,
            providerRef: restored.externalId,
            ip: restored.ip ?? instance.ip,
            sshPort: restored.sshPort,
            portMappings: restored.portMappings ?? instance.portMappings,
            errorMessage: null,
            updatedAt: new Date(),
          },
        },
      );
      if (userId && updated.modifiedCount === 1) {
        await this.realtime.instanceStatus(instanceId, userId, InstanceStatus.RUNNING);
      }
      this.logger.log(
        `restore ready backup=${backupId} instance=${instanceId} ref=${restored.externalId.slice(0, 12)}`,
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.error(`restore failed ${backupId}: ${message}`);
      await failInstance(message);
      throw err;
    }
  }

  private async backupNode(nodeId: string) {
    const node = await NodeModel.findById(nodeId).lean<BackupNode | null>();
    if (!node) throw new AppError('BACKUP_NODE_UNAVAILABLE', 'The backup cluster node is unavailable.', 503);
    return node;
  }

  private requireDockerNode(node: { runtime?: string }) {
    if (node.runtime === 'incus') {
      throw new AppError('BACKUP_RUNTIME_UNSUPPORTED', 'Instance backups are not available on Incus nodes.', 409);
    }
  }

  private nodeConnection(node: BackupNode): BackupConnection {
    const creds = resolveNodeSshCreds(node, this.config.getOrThrow<string>('ONBOARD_ENC_KEY'));
    const hostFingerprints = new Set<string>();
    for (const line of creds.knownHosts?.split('\n') ?? []) {
      const [host, type, key] = line.trim().split(/\s+/);
      if (host && !host.startsWith('#') && type && key) {
        hostFingerprints.add(createHash('sha256').update(Buffer.from(key, 'base64')).digest('hex'));
      }
    }
    const fingerprint = node.sshHostKeyFingerprint?.replace(/^SHA256:/, '');
    if (fingerprint) hostFingerprints.add(Buffer.from(fingerprint, 'base64').toString('hex'));
    return { ...creds, hostFingerprints };
  }

  private async backupLocation(row: BackupRow) {
    const id = String(row._id ?? row.id);
    if (!row.nodeIdAtBackup || row.relPath !== `node:${backupRelPath(row.instanceId, id)}`) {
      throw new AppError('BACKUP_LOCATION_UNAVAILABLE', 'This backup is not stored on a cluster node.', 409);
    }
    return this.nodeConnection(await this.backupNode(row.nodeIdAtBackup));
  }

  private async removeArchive(row: BackupRow, backupId: string) {
    if (!row.relPath?.startsWith('node:')) return;
    const connection = await this.backupLocation(row);
    await this.sshOnNode(connection, `rm -f -- ${nodeBackupPath(row.instanceId, backupId)}`);
  }

  private nodeCommand(connection: BackupConnection, script: string) {
    return new Promise<{ client: Client; channel: ClientChannel }>((resolve, reject) => {
      const client = new Client();
      client.once('error', reject);
      client.once('ready', () => {
        client.exec(`bash -c ${shellArg(script)}`, (error, channel) => {
          if (error) {
            client.end();
            reject(error);
            return;
          }
          client.on('error', () => channel.destroy());
          channel.once('close', () => client.end());
          resolve({ client, channel });
        });
      });
      client.connect({
        host: connection.host,
        port: connection.port,
        username: connection.user,
        password: connection.password,
        privateKey: connection.privateKey,
        passphrase: connection.passphrase,
        readyTimeout: 20_000,
        keepaliveInterval: 30_000,
        keepaliveCountMax: 3,
        ...(connection.hostFingerprints.size ? {
          hostHash: 'sha256',
          hostVerifier: (hash: string) => connection.hostFingerprints.has(hash),
        } : {}),
      });
    });
  }

  private async sshOnNode(connection: BackupConnection, script: string): Promise<string> {
    const { channel, client } = await this.nodeCommand(connection, script);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        client.end();
        reject(new Error('Cluster backup command timed out.'));
      }, 30 * 60_000);
      let stdout = '';
      let stderr = '';
      channel.on('data', (chunk: Buffer) => { stdout = (stdout + chunk.toString('utf8')).slice(0, 4000); });
      channel.stderr.on('data', (chunk: Buffer) => { stderr = (stderr + chunk.toString('utf8')).slice(0, 4000); });
      channel.once('error', (error: Error) => {
        clearTimeout(timer);
        reject(error);
      });
      channel.once('close', (code: number | undefined) => {
        clearTimeout(timer);
        if (code === 0) resolve(stdout);
        else reject(new Error((stderr || stdout || `SSH command exited with code ${code}`).slice(0, 800)));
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
