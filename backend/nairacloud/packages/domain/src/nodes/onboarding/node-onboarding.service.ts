import { Injectable, Logger } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { ConfigService } from '@nestjs/config';
import { AppError, JOBS, QUEUES, aes256GcmEncrypt, randomToken } from '@nairacloud/common';
import { NodeModel, NodeStatus } from '@nairacloud/mongoose';
import { RealtimePublisher, ProbeProgressData } from '../../realtime/realtime.publisher';
import { AlertsService } from '../../alerts/alerts.service';
import { OnboardNodeDto } from './onboard-node.dto';
import { ProbeNodeDto } from './probe-node.dto';
import { SshSession, type SshLiveEvent } from './ssh-executor';
import { pushCommandLog, type CommandLogEntry } from './command-log';
import { assertKeyPairMatch, ensureAuthorizedKeysSnippet } from './ssh-keys';

const DEFAULT_CAPACITY = {
  totalCpu: 8,
  totalRamMb: 32_768,
  totalStorageGb: 500,
  reservedCpu: 1,
  reservedRamMb: 4_096,
  reservedStorageGb: 50,
} as const;

type ProbeStep = { cmd: string; out: string; code: number };

type CapacitySlice = { cpu: number; ramMb: number; storageGb: number };

type ProbePlan = {
  id: string;
  label: string;
  mode: 'one' | 'split' | 'custom';
  slices: CapacitySlice[];
};

type ProbeResult = {
  ip: string;
  cpu: number;
  ramMb: number;
  storageGb: number;
  os?: string;
  arch?: string;
  dockerInstalled: boolean;
  containers: { id: string; name: string; image: string; status: string }[];
  useCase?: string;
  floor: CapacitySlice;
  ceiling: CapacitySlice;
  plans?: ProbePlan[];
  transcript: ProbeStep[];
};

function roundCpu(n: number): number {
  return Math.round(n * 100) / 100;
}

function suggestFloor(cpu: number, ramMb: number, storageGb: number): CapacitySlice {
  return {
    cpu: roundCpu(Math.min(cpu * 0.5, Math.max(0.25, cpu * 0.15))),
    ramMb: Math.min(ramMb, Math.max(512, Math.round(ramMb * 0.2))),
    storageGb: Math.min(storageGb, Math.max(5, Math.round(storageGb * 0.1))),
  };
}

function buildSellPlans(sell: CapacitySlice): ProbePlan[] {
  const plans: ProbePlan[] = [
    {
      id: 'whole',
      label: 'Sell whole sellable capacity',
      mode: 'one',
      slices: [{ ...sell }],
    },
  ];
  for (const n of [2, 3, 4, 6, 8]) {
    const cpu = roundCpu(sell.cpu / n);
    const ramMb = Math.floor(sell.ramMb / n);
    const storageGb = Math.floor(sell.storageGb / n);
    if (cpu < 0.25 || ramMb < 256 || storageGb < 5) continue;
    plans.push({
      id: `split-${n}`,
      label: `Split into ${n} equal VMs`,
      mode: 'split',
      slices: Array.from({ length: n }, () => ({ cpu, ramMb, storageGb })),
    });
  }
  // One smaller “starter” size if the whole sellable box is bigger than a micro VM.
  if (sell.cpu >= 0.5 && sell.ramMb >= 512 && sell.storageGb >= 10) {
    const micro = {
      cpu: roundCpu(Math.max(0.25, sell.cpu / 4)),
      ramMb: Math.max(256, Math.floor(sell.ramMb / 4)),
      storageGb: Math.max(5, Math.floor(sell.storageGb / 4)),
    };
    const count = Math.max(
      1,
      Math.min(
        Math.floor(sell.cpu / micro.cpu),
        Math.floor(sell.ramMb / micro.ramMb),
        Math.floor(sell.storageGb / micro.storageGb),
      ),
    );
    if (count >= 2) {
      plans.push({
        id: 'micro',
        label: `Pack ${count} smaller VMs (${micro.cpu}vCPU / ${micro.ramMb}MB / ${micro.storageGb}GB)`,
        mode: 'custom',
        slices: Array.from({ length: count }, () => ({ ...micro })),
      });
    }
  }
  return plans;
}

const DOCKER_PS = "docker ps -a --format '{{.ID}}\t{{.Names}}\t{{.Image}}\t{{.Status}}'";

@Injectable()
export class NodeOnboardingService {
  private readonly logger = new Logger(NodeOnboardingService.name);

  constructor(
    private readonly config: ConfigService,
    private readonly realtime: RealtimePublisher,
    private readonly alerts: AlertsService,
    @InjectQueue(QUEUES.NODE_ONBOARDING) private readonly queue: Queue,
  ) {}

  async onboard(dto: OnboardNodeDto) {
    const existing = await NodeModel.findOne({ name: dto.name });
    const active = existing && existing.status === NodeStatus.PROVISIONING;
    if (active) throw new AppError('NODE_EXISTS', 'Node already onboarded', 409);
    if (!dto.sshPassword && !dto.sshPrivateKey) {
      throw new AppError(
        'VALIDATION_ERROR',
        'Provide an SSH password or a public+private key pair',
        400,
      );
    }
    let matchedPublic: string | undefined;
    if (dto.sshPrivateKey) {
      matchedPublic = assertKeyPairMatch(
        dto.sshPrivateKey,
        dto.sshPublicKey ?? '',
        dto.sshPrivateKeyPassphrase,
      );
    }
    const agentHmac = randomToken(32);
    const encKey = this.config.get<string>('ONBOARD_ENC_KEY') || '';
    if (!encKey) throw new AppError('NOT_CONFIGURED', 'ONBOARD_ENC_KEY not set', 500);

    const data = {
      name: dto.name,
      provider: dto.provider,
      region: dto.region,
      ip: dto.ip,
      sshUser: dto.sshUser ?? 'root',
      sshPort: dto.sshPort ?? 22,
      sshPasswordEnc: dto.sshPassword ? aes256GcmEncrypt(dto.sshPassword, encKey) : null,
      ...(dto.sshPrivateKey
        ? {
            sshKeyPrivateEnc: aes256GcmEncrypt(dto.sshPrivateKey, encKey),
            sshKeyPublic: matchedPublic,
            sshKeyPassphraseEnc: dto.sshPrivateKeyPassphrase
              ? aes256GcmEncrypt(dto.sshPrivateKeyPassphrase, encKey)
              : null,
          }
        : {}),
      agentHmacSecret: aes256GcmEncrypt(agentHmac, encKey),
      sellPlan: dto.sellPlan ?? null,
      purpose: dto.purpose ?? 'public',
      // Incus never hosts DinD. Explicit flag wins; otherwise legacy dedicated → true.
      allowsContainerization:
        dto.runtime === 'incus'
          ? false
          : typeof dto.allowsContainerization === 'boolean'
            ? dto.allowsContainerization
            : (dto.purpose ?? 'public') === 'dedicated',
      runtime: dto.runtime === 'incus' ? 'incus' : 'docker',
      totalCpu: dto.cpu ?? DEFAULT_CAPACITY.totalCpu,
      totalRamMb: dto.ramMb ?? DEFAULT_CAPACITY.totalRamMb,
      totalStorageGb: dto.storageGb ?? DEFAULT_CAPACITY.totalStorageGb,
      reservedCpu: dto.reservedCpu ?? DEFAULT_CAPACITY.reservedCpu,
      reservedRamMb: dto.reservedRamMb ?? DEFAULT_CAPACITY.reservedRamMb,
      reservedStorageGb: dto.reservedStorageGb ?? DEFAULT_CAPACITY.reservedStorageGb,
      commandLog:
        Array.isArray(dto.commandLog) && dto.commandLog.length
          ? pushCommandLog(
              existing?.commandLog,
              ...(dto.commandLog as any[]).map((e) => ({
                at: e.at || new Date().toISOString(),
                stage: e.stage || 'probe',
                cmd: e.cmd,
                out: e.out ?? '',
                code: typeof e.code === 'number' ? e.code : 0,
              })),
            )
          : undefined,
      status: NodeStatus.PROVISIONING,
      onboardError: null,
    };
    let node;
    try {
      node = existing
        ? await NodeModel.findOneAndUpdate({ _id: existing.id }, { $set: data }, { new: true })
        : await NodeModel.create(data);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.error(`onboard persist failed: ${msg}`);
      throw new AppError(
        'ONBOARD_PERSIST_FAILED',
        msg.includes('Unknown argument')
          ? 'Could not save the node record. Check SSH credentials and capacity fields.'
          : msg.slice(0, 500),
        400,
      );
    }
    await this.realtime.nodeStatus(node.id, NodeStatus.PROVISIONING);
    try {
      await this.queue.add(
        JOBS.NODE_ONBOARD,
        { nodeId: node.id },
        {
          attempts: 3,
          backoff: { type: 'exponential', delay: 15_000 },
          removeOnComplete: { age: 24 * 3600 },
          removeOnFail: { age: 7 * 24 * 3600 },
        },
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.error(`onboard queue add failed for ${node.name}: ${msg}`);
      await NodeModel.updateOne(
        { _id: node.id },
        {
          $set: {
            status: NodeStatus.FAILED,
            onboardError: `Failed to queue onboard job: ${msg.slice(0, 400)}`,
          },
        },
      );
      await this.realtime.nodeStatus(node.id, NodeStatus.FAILED);
      throw new AppError(
        'ONBOARD_QUEUE_FAILED',
        `Node saved but job was not queued: ${msg.slice(0, 300)}`,
        500,
      );
    }
    this.logger.log(`node ${dto.name} (${dto.ip}) queued`);
    return node;
  }

  /**
   * Re-queue install for an existing node using credentials already stored
   * on the node record (no password re-entry).
   */
  async retryOnboard(nodeId: string) {
    const node = await NodeModel.findOne({ _id: nodeId });
    if (!node) throw new AppError('NOT_FOUND', 'Node not found', 404);
    if (!node.ip)
      throw new AppError('VALIDATION_ERROR', 'Node has no IP/hostname to SSH into', 400);
    if (!node.sshPasswordEnc && !node.sshKeyPrivateEnc) {
      throw new AppError(
        'VALIDATION_ERROR',
        'No SSH credentials stored on this node. Use Add node and enter the password again.',
        400,
      );
    }

    const updated = await NodeModel.findOneAndUpdate(
      { _id: node._id },
      { $set: { status: NodeStatus.PROVISIONING, onboardError: null } },
      { new: true },
    );
    if (!updated) throw new AppError('NOT_FOUND', 'Node not found', 404);
    await this.realtime.nodeStatus(updated._id, NodeStatus.PROVISIONING);
    try {
      // Deterministic jobId so an impatient double-click (or a stuck job
      // followed by retries) cannot pile up duplicates. BullMQ silently
      // ignores an add whose jobId already exists in ANY state — including
      // completed — so drain the stale record first, then re-add.
      const jobId = `onboard-${updated._id}`;
      try {
        await this.queue.remove(jobId);
      } catch {
        // Nothing to drain (first onboard, or Bull already cleaned it).
      }
      await this.queue.add(
        JOBS.NODE_ONBOARD,
        { nodeId: updated._id },
        {
          jobId,
          attempts: 3,
          backoff: { type: 'exponential', delay: 15_000 },
          removeOnComplete: { age: 24 * 3600 },
          removeOnFail: { age: 7 * 24 * 3600 },
        },
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.error(`retry-onboard queue add failed for ${updated.name}: ${msg}`);
      await NodeModel.updateOne(
        { _id: updated._id },
        {
          $set: {
            status: NodeStatus.FAILED,
            onboardError: `Failed to queue onboard job: ${msg.slice(0, 400)}`,
          },
        },
      );
      await this.realtime.nodeStatus(updated.id, NodeStatus.FAILED);
      throw new AppError(
        'ONBOARD_QUEUE_FAILED',
        `Retry saved but job was not queued: ${msg.slice(0, 300)}`,
        500,
      );
    }
    this.logger.log(`node ${updated.name} (${updated.ip}) re-queued for onboard`);
    return updated;
  }

  async probe(dto: ProbeNodeDto) {
    if (!dto.sshPassword && !dto.sshPrivateKey) {
      throw new AppError(
        'VALIDATION_ERROR',
        'Provide an SSH password or a public+private key pair',
        400,
      );
    }
    if (dto.sshPrivateKey) {
      assertKeyPairMatch(dto.sshPrivateKey, dto.sshPublicKey ?? '', dto.sshPrivateKeyPassphrase);
    }

    const session = new SshSession();
    const transcript: ProbeStep[] = [];
    const publish = (data: Omit<ProbeProgressData, 'nodeId' | 'timestamp'>) => {
      void this.realtime
        .probeProgress({ nodeId: dto.ip, timestamp: new Date().toISOString(), ...data })
        .catch((err) => this.logger.warn(`probe progress publish failed: ${err}`));
    };
    const onLive = (cmd: string, ev: SshLiveEvent) => {
      if (ev.kind === 'chunk') {
        const out = ev.text.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').slice(-600);
        if (out.trim()) publish({ step: 'chunk', cmd, out });
        return;
      }
      if (ev.kind === 'ai-input') {
        publish({
          step: 'ai-input',
          cmd,
          aiInput: ev.input,
          aiReason: ev.reason,
          aiSource: ev.source,
        });
        return;
      }
      if (ev.kind === 'ai-watching') publish({ step: 'ai-watching', cmd, aiReason: ev.reason });
      if (ev.kind === 'ai-hold') publish({ step: 'ai-hold', cmd, aiReason: ev.reason });
    };
    const record = async (cmd: string): Promise<string> => {
      publish({ step: 'exec', cmd });
      // Skip login scripts (they can block on a prompt) and print a marker so
      // we do not wait for an SSH channel that never closes.
      const quoted = `'${cmd.replace(/'/g, `'\\''`)}'`;
      const wrapped =
        `if command -v bash >/dev/null 2>&1; then bash --noprofile --norc -c ${quoted}; else sh -c ${quoted}; fi; ` +
        `ec=$?; printf '\\n__NC_DONE__:%s\\n' "$ec"; exit "$ec"`;
      try {
        const r = await session.exec(wrapped, 45_000, {
          enableGroqObserver: false,
          onLive: (ev) => onLive(cmd, ev),
        });
        transcript.push({ cmd, out: r.out.trim(), code: r.code });
        publish({ step: 'output', cmd, out: r.out.trim().slice(-800), code: r.code });
        return r.out.trim();
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        transcript.push({ cmd, out: msg, code: -1 });
        publish({ step: 'error', cmd, out: msg.slice(0, 500) });
        throw err;
      }
    };
    try {
      publish({ step: 'connecting' });
      await session.connect({
        host: dto.ip,
        port: dto.sshPort ?? 22,
        user: dto.sshUser ?? 'root',
        password: dto.sshPassword,
        privateKey: dto.sshPrivateKey,
        passphrase: dto.sshPrivateKeyPassphrase,
        timeoutMs: dto.timeoutMs ?? 20_000,
      });
      publish({ step: 'connected' });
      // When both password and a key pair are provided, install the public key
      // so later worker SSH can use the private key without a password.
      if (dto.sshPassword && dto.sshPrivateKey && dto.sshPublicKey) {
        await record(ensureAuthorizedKeysSnippet(dto.sshPublicKey));
      }
      const cpu = Math.max(1, parseInt(await record('nproc'), 10) || 1);
      const memKb =
        parseInt(await record("grep '^MemTotal' /proc/meminfo | awk '{print $2}'"), 10) || 0;
      const ramMb = Math.max(512, Math.round(memKb / 1024));
      const storageGb = Math.max(
        1,
        Math.round(
          (parseInt(await record("df -B1 / | tail -1 | awk '{print $2}'"), 10) || 0) /
            1_000_000_000,
        ),
      );
      const os = await record(
        '(. /etc/os-release >/dev/null 2>&1 && echo "$PRETTY_NAME") || uname -o',
      );
      const arch = await record('uname -m');

      // Detect Docker and enumerate live containers so the control plane can
      // reconcile their resource usage before selling capacity on this box.
      let dockerInstalled = false;
      let containers: ProbeResult['containers'] = [];
      try {
        const ver = await record('docker --version');
        // The wrapped command prints __NC_DONE__:<exit_code>; parse it from output
        const exitCodeMatch = ver.match(/__NC_DONE__:(\d+)/);
        const exitCode = exitCodeMatch ? Number(exitCodeMatch[1]) : -1;
        dockerInstalled =
          ver.length > 0 && !ver.toLowerCase().includes('not found') && exitCode !== 127; // command not found = not installed
        publish({ step: 'docker-detected', out: ver.slice(0, 200) });
      } catch {
        dockerInstalled = false;
      }
      if (dockerInstalled) {
        try {
          publish({ step: 'docker-ps' });
          const raw = await record(DOCKER_PS);
          containers = raw
            .split('\n')
            .filter((l) => l.trim())
            .map((l: string) => {
              const [id, name, image, status] = l.split('\t');
              return { id: id ?? '', name: name ?? '', image: image ?? '', status: status ?? '' };
            });
          publish({ step: 'docker-ps-done', out: `${containers.length} containers found` });
        } catch {
          containers = [];
        }
      }
      const floor = suggestFloor(cpu, ramMb, storageGb);
      const ceiling: CapacitySlice = {
        cpu: roundCpu(Math.max(0.25, cpu - floor.cpu)),
        ramMb: Math.max(256, ramMb - floor.ramMb),
        storageGb: Math.max(5, storageGb - floor.storageGb),
      };
      const plans = buildSellPlans(ceiling);
      const useCase =
        cpu <= 1
          ? 'Small host — keep a floor for the OS, then sell the rest whole or as a few micro VMs'
          : cpu <= 4
            ? 'Mid host — floor for the OS, sell the rest whole or split 2–4 ways'
            : 'Large host — floor for the OS, sell up to the ceiling as many equal VMs';

      publish({ step: 'complete' });
      return {
        ip: dto.ip,
        cpu,
        ramMb,
        storageGb,
        os,
        arch,
        dockerInstalled,
        containers,
        useCase,
        floor,
        ceiling,
        plans,
        transcript,
      };
    } finally {
      session.end();
    }
  }
}
