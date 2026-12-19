import { isIP } from 'node:net';
import { deferContendedRelease, ReleaseContentionError, ReleaseLockBusyError, WorkspaceAdmissionBusyError } from './release-contention';
import { buildWorkerConcurrency } from './worker-capacity';
import { GUEST_ARCHIVE_VALIDATED, guestArchiveValidationCommand, guestArtifactArchiveCommand, guestBuiltArchiveValidationCommand, projectNpmCache, stripArchiveTopLevel } from './release-performance';
import { guestSshEndpoint } from '../guest-cluster-storage';
import { Processor, WorkerHost } from '@nestjs/bullmq';
import { ConfigService } from '@nestjs/config';
import { Logger } from '@nestjs/common';
import { Job } from 'bullmq';
import { JOBS, QUEUES } from '@nairacloud/common';
import { aes256GcmDecrypt, SecretsScrubber } from '@nairacloud/common';
import { BuildJobModel, InstanceModel, InstanceStatus, NodeModel, PlanModel } from '@nairacloud/mongoose';
import { AdapterRegistry } from '@nairacloud/provider-adapter';
import { normalizeRoutes, hostsForRoute, MAX_ROUTES_PER_INSTANCE, type SiteRoute } from '../instances/site-routes';
import { ReleaseDeploymentsService } from './release-deployments.service';
import { SshSession, SshLiveEvent } from '../nodes/onboarding/ssh-executor';
import { ProvisioningService } from '../provisioning/provisioning.service';
import { LogsService } from '../logs/logs.service';
import { BillingService } from '../billing/billing.service';
import { isReleaseJobPayload } from './release-job.contract';
import type { ReleaseJobPayload } from './release-job.contract';

const BUILD_TIMEOUT_MS = 300_000;
const INSTANCE_READY_TIMEOUT_MS = 300_000;
const INSTANCE_READY_POLL_MS = 2_000;

type ReleaseLogStep = 'clone' | 'install' | 'build' | 'deploy' | 'runtime';

/**
 * Buffers release command output into complete lines, scrubs known environment
 * values and secret patterns, and appends each line to the release log stream.
 */
class ReleaseOutputWriter {
  private readonly pending = new Map<string, string>();
  private readonly scrubber = new SecretsScrubber();
  private readonly secretValues: string[];
  private chain: Promise<void> = Promise.resolve();

  constructor(
    private readonly logs: LogsService,
    private readonly streamId: string,
    environment: Record<string, string>,
    private readonly onError: (error: unknown) => void,
  ) {
    this.secretValues = Object.values(environment)
      .filter((value): value is string => typeof value === 'string' && value.length >= 4)
      .sort((a, b) => b.length - a.length);
  }

  write(text: string, step: ReleaseLogStep, stream: 'stdout' | 'stderr' = 'stdout'): void {
    if (!text) return;
    const key = `${step}:${stream}`;
    const combined = (this.pending.get(key) ?? '') + text;
    const lines = combined.split(/\r?\n/);
    const remainder = lines.pop() ?? '';
    if (remainder.length > 8_000) {
      lines.push(remainder);
      this.pending.set(key, '');
    } else {
      this.pending.set(key, remainder);
    }
    for (const line of lines) this.enqueue(line, step, stream);
  }

  async end(): Promise<void> {
    for (const [key, remainder] of this.pending) {
      if (!remainder) continue;
      const [step, stream] = key.split(':');
      this.enqueue(remainder, step as ReleaseLogStep, stream as 'stdout' | 'stderr');
    }
    this.pending.clear();
    await this.chain;
  }

  private enqueue(line: string, step: ReleaseLogStep, stream: 'stdout' | 'stderr'): void {
    if (!line.trim()) return;
    let safe = line;
    for (const value of this.secretValues) {
      safe = safe.split(value).join('***REDACTED***');
    }
    safe = this.scrubber.scrub(safe).slice(0, 4_000);
    this.chain = this.chain
      .then(async () => {
        await this.logs.appendChunk(this.streamId, safe, { step, stream });
      })
      .catch((error) => {
        this.onError(error);
      });
  }
}

@Processor(QUEUES.BUILDS, { concurrency: buildWorkerConcurrency(process.env.BUILD_WORKER_CONCURRENCY) })
export class BuildQueueProcessor extends WorkerHost {
  private readonly logger = new Logger(BuildQueueProcessor.name);

  constructor(
    private readonly provisioning: ProvisioningService,
    private readonly logs: LogsService,
    private readonly billing: BillingService,
    private readonly releases: ReleaseDeploymentsService,
    private readonly adapters: AdapterRegistry,
    private readonly config: ConfigService,
  ) {
    super();
  }

  async process(job: Job<{ buildId?: string; instanceId?: string } & Partial<ReleaseJobPayload>>, token?: string): Promise<void> {
    if (job.name === JOBS.RECOVER_PENDING_RELEASES) {
      const result = await this.releases.recoverPendingReleases();
      this.logger.log(`release recovery sweep: scanned=${result.scanned} dispatched=${result.dispatched}`);
      return;
    }

    if (job.name === JOBS.RECONCILE_RUNNING_RELEASES) {
      const result = await this.releases.reconcileRunningReleases();
      this.logger.log(
        `running release reconciliation: scanned=${result.scanned} activated=${result.activated} recoveryRequired=${result.recoveryRequired}`,
      );
      return;
    }

    if (job.name === JOBS.DEPLOY_RELEASE) {
      try {
        if (!isReleaseJobPayload(job.data, job.id === undefined ? undefined : String(job.id))) {
          throw new Error('Release job payload is invalid or does not match its deterministic queue identity');
        }
        const maxAttempts = Number(job.opts.attempts ?? 1);
        const isFinalAttempt = job.attemptsMade + 1 >= maxAttempts;
        await this.runReleaseDeployment(job.data.releaseId, job.data.partnerId, isFinalAttempt);
      } catch (err) {
        if (err instanceof ReleaseContentionError) {
          await deferContendedRelease(job, token, err);
        }
        const message = err instanceof Error ? err.message : String(err);
        this.logger.error(`release deployment failed: release=${job.data.releaseId ?? 'unknown'} error=${message}`);
        throw err;
      }
      return;
    }

    const { buildId, instanceId: inputInstanceId } = job.data;
    if (!buildId) throw new Error('Build job is missing its build ID');
    this.logger.log(`build job started: build=${buildId} instance=${inputInstanceId ?? 'new'}`);
    try {
      await this.runBuild(buildId, inputInstanceId);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.error(`build job failed: build=${buildId} error=${message}`);
      throw err;
    }
  }

  private async runBuild(buildId: string, inputInstanceId?: string): Promise<void> {
    const build = await this.getBuild(buildId);
    if (!build) {
      throw new Error('Build not found');
    }
    if (build.status === 'CANCELED') {
      this.logger.log(`build canceled: build=${buildId}`);
      return;
    }
    if (!build.plan) {
      throw new Error('Build has no plan');
    }

    if (inputInstanceId && inputInstanceId !== build.instanceId) {
      await this.failBuild(buildId, 'Queue target does not match the recorded build target');
      return;
    }
    const instanceId = build.instanceId;
    let instance = instanceId
      ? (await InstanceModel.findOne({ _id: instanceId, partnerId: build.partnerId, deletedAt: null }).lean()) as any
      : null;
    if (instanceId && !instance) {
      await this.failBuild(buildId, 'Build target not found for this partner');
      return;
    }

    if (!instance || instance.status !== InstanceStatus.RUNNING) {
      const planId = build.plan.id ?? build.plan._id;
      if (!planId) {
        await this.failBuild(buildId, 'Build has no valid plan');
        return;
      }
      this.logger.log(`ensuring instance for build=${buildId}`);
      const target = await this.provisionOrRebuildBuildInstance(build, String(planId), instance);
      instance = await this.waitForInstanceReady(target, build.partnerId);
      if (!instance) {
        await this.failBuild(buildId, 'Instance failed to become ready');
        return;
      }
    }

    await this.executeBuild(build, instance);
  }


  /**
   * Deploy a pre-built immutable artifact from storage. The previous process
   * and edge route stay live while the candidate is staged on a separate port.
   */
  private async runReleaseDeployment(
    releaseId: string,
    partnerId: string,
    isFinalAttempt: boolean,
  ): Promise<void> {
    const release = await this.releases.findForWorker(releaseId, partnerId);
    if (release.status === 'ACTIVE') return;
    if (release.status === 'RECOVERY_REQUIRED') {
      throw new Error('This release is quarantined for manual recovery and must not be replayed automatically');
    }

    const instance = await InstanceModel.findOne({
      _id: release.instanceId,
      partnerId,
      deletedAt: null,
      status: InstanceStatus.RUNNING,
    }).lean() as any;
    if (!instance) throw new Error('Target shared cluster is not running or is not owned by this partner');

    const admission = await this.releases.acquireWorkspaceAdmission(
      instance, partnerId, (message) => this.logger.warn(message),
    );
    if (!admission) throw new WorkspaceAdmissionBusyError();
    try {
      await this.activateRelease(release, instance, partnerId, isFinalAttempt);
    } finally {
      await admission.release();
    }
  }

  private async activateRelease(
    release: Awaited<ReturnType<ReleaseDeploymentsService['findForWorker']>>,
    instance: any,
    partnerId: string,
    isFinalAttempt: boolean,
  ): Promise<void> {

    // Each project has its own route and active-release pointer while the
    // cluster remains shared. The instance-level pending field below is only
    // a short-lived lock that serializes route-table mutations.
    const projectRoute = await this.releases.ensureProjectRoute(
      partnerId,
      release.projectId,
      release.instanceId,
      release.customDomains ?? [],
    );
    const routeLabel = String(release.routeLabel || projectRoute.routeLabel);
    if (projectRoute.activeReleaseId === String(release._id)) {
      await this.releases.update(String(release._id), partnerId, {
        status: 'ACTIVE',
        activatedAt: release.activatedAt ?? new Date(),
        error: null,
      });
      await this.releases.clearPendingProjectRoute(partnerId, release.projectId, String(release._id));
      await InstanceModel.updateOne(
        { _id: instance._id, partnerId, deplogramPendingReleaseId: String(release._id) },
        { $set: { deplogramPendingReleaseId: null, updatedAt: new Date() } },
      );
      return;
    }

    const node = instance.nodeId
      ? await NodeModel.findOne({ _id: instance.nodeId }).lean() as any
      : null;
    if (!node?.agentUrl || !node?.agentHmacSecret) throw new Error('Target instance node has no configured agent connection');
    const { host: sshHost, port: sshPort } = guestSshEndpoint(instance, node);
    const guestIp = String(instance.ip ?? '');
    const addressFamily = isIP(guestIp);
    const healthHost = addressFamily === 6 ? `[${guestIp}]` : addressFamily === 4 ? guestIp : '127.0.0.1';

    const releaseKey = String(release._id);

    // A compare-and-set lock prevents two releases from racing on one instance.
    const locked = await InstanceModel.findOneAndUpdate(
      {
        _id: instance._id,
        partnerId,
        deletedAt: null,
        status: InstanceStatus.RUNNING,
        $or: [
          { deplogramPendingReleaseId: null },
          { deplogramPendingReleaseId: releaseKey },
        ],
      },
      { $set: { deplogramPendingReleaseId: releaseKey, updatedAt: new Date() } },
      { new: true },
    ).lean();
    if (!locked) {
      const current = await InstanceModel.findOne({
        _id: instance._id, partnerId, deletedAt: null, status: InstanceStatus.RUNNING,
      }).select({ _id: 1 }).lean();
      if (!current) throw new Error('Target shared cluster is no longer running or owned by this partner');
      // Move the job out of the active queue until the holder finishes. Never
      // clear an instance lock here: recovery may require operator review.
      throw new ReleaseLockBusyError();
    }

    // Use the document returned by the lock operation, not the earlier read:
    // a release may have completed between the initial read and lock acquisition.
    const lockedInstance = locked as any;
    const originalRoutes = normalizeRoutes(lockedInstance.routes, {
      webOriginPort: lockedInstance.webOriginPort,
      customDomains: lockedInstance.customDomains,
    });
    const previousReleaseId = projectRoute.activeReleaseId ?? null;
    const previousReleasePort = projectRoute.activePort ?? null;
    const previousInstanceReleaseId = lockedInstance.deplogramActiveReleaseId ?? null;
    const previousInstanceReleasePort = lockedInstance.deplogramActiveReleasePort ?? null;
    const previousRoutes = originalRoutes.map((route) => ({
      ...route,
      customDomains: [...(route.customDomains ?? [])],
    }));
    let ssh: SshSession | null = null;
    let edgeAdapter: any = null;
    let edgeRef: any = null;
    let activationAttempted = false;
    let output: ReleaseOutputWriter | null = null;
    let activeStep: 'build' | 'runtime' | 'deploy' = 'deploy';
    let candidatePort = Number(release.candidatePort) || this.candidatePort(releaseKey);
    const releaseDir = `/opt/nairacloud/deplogram/releases/${releaseKey}`;
    const archivePath = `/tmp/deplogram-${releaseKey}.tar.gz`;
    const pidPath = `${releaseDir}/app.pid`;
    const logPath = `${releaseDir}/app.log`;
    const envFilePath = `/opt/nairacloud/deplogram/env/${releaseKey}.env`;

    let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
    try {
      await this.releases.beginProjectRouteRelease(
        partnerId,
        release.projectId,
        releaseKey,
        candidatePort,
      );
      await this.releases.update(releaseKey, partnerId, {
        status: 'RUNNING',
        previousReleaseId,
        previousReleasePort,
        previousRoutes,
        candidatePort,
        error: null,
      });
      // Keep the lease fresh during long builds, SSH operations, and health checks.
      // A dead worker stops refreshing it, allowing the reconciliation sweep to act.
      heartbeatTimer = setInterval(() => {
        void this.releases.touchRunningHeartbeat(releaseKey, partnerId).catch((heartbeatError) => {
          this.logger.warn(`Release heartbeat failed for ${releaseKey}: ${(heartbeatError as Error).message}`);
        });
      }, 30_000);

      const rootPassword = this.decryptRootPassword(instance);
      if (!rootPassword) throw new Error('Could not decrypt target instance SSH credentials');
      ssh = new SshSession();
      await ssh.connect({
        host: sshHost,
        port: sshPort,
        user: 'root',
        password: rootPassword,
        timeoutMs: BUILD_TIMEOUT_MS,
      });

      let environment: Record<string, string> = {};
      if (release.envEnc) {
        environment = JSON.parse(aes256GcmDecrypt(
          String(release.envEnc),
          this.config.getOrThrow<string>('ONBOARD_ENC_KEY'),
        ));
      }
      if (!environment || typeof environment !== 'object' || Array.isArray(environment)) {
        throw new Error('Stored release environment is invalid');
      }
      try {
        let logStreamId = typeof release.logStreamId === 'string' ? release.logStreamId : '';
        if (!logStreamId) {
          const stream = await this.logs.createStream({
            partnerId,
            deploymentId: release.deploymentId,
            title: `Release ${release.deploymentId}`,
          });
          logStreamId = stream.streamId;
          await this.releases.update(releaseKey, partnerId, { logStreamId });
        }
        output = new ReleaseOutputWriter(this.logs, logStreamId, environment, (logError) => {
          this.logger.warn(`Release log stream write failed for ${releaseKey}: ${(logError as Error).message}`);
        });
      } catch (logError) {
        this.logger.warn(`Release log stream unavailable for ${releaseKey}: ${(logError as Error).message}`);
      }
      const envFile = Object.entries(environment)
        .map(([key, value]) => {
          if (!/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(key) || typeof value !== 'string' || value.includes('\0')) {
            throw new Error(`Invalid stored environment variable: ${key}`);
          }
          return `${key}=${this.shellQuote(value)}`;
        })
        .join('\n');
      await ssh.mustExec(`mkdir -p /opt/nairacloud/deplogram/env && chmod 700 /opt/nairacloud/deplogram/env`, 15_000);
      await ssh.writeFile(envFilePath, envFile);
      await ssh.mustExec(`chmod 600 ${this.shellQuote(envFilePath)}`, 10_000);

      // Detect a candidate left healthy by a previous worker attempt before
      // touching its directory. This makes retries safe after a process restart.
      const initialPid = await ssh.exec(
        `test -s ${this.shellQuote(pidPath)} && kill -0 "$(cat ${this.shellQuote(pidPath)})"`,
        5_000,
        { enableGroqObserver: false },
      );
      let candidateAlreadyHealthy = false;
      if (initialPid.code === 0) {
        const probe = await ssh.exec(
          `curl -fsS --max-time 2 ${this.shellQuote(`http://${healthHost}:${candidatePort}${release.healthPath || '/'}`)} >/dev/null`,
          5_000,
          { enableGroqObserver: false },
        );
        candidateAlreadyHealthy = probe.code === 0;
      }

      if (!candidateAlreadyHealthy) {
        if (initialPid.code === 0) {
          await ssh.exec(`kill "$(cat ${this.shellQuote(pidPath)})" 2>/dev/null || true`, 10_000, { enableGroqObserver: false });
        }
        // If the deterministic port is occupied by another process, find and
        // persist a free candidate port before starting anything.
        for (let offset = 0; offset < 12000; offset += 1) {
          const candidate = 31000 + ((candidatePort - 31000 + offset) % 12000);
          const occupied = await ssh.exec(
            `ss -ltnH | grep -E '[:.]${candidate}([[:space:]]|$)'`,
            5_000,
            { enableGroqObserver: false },
          );
          if (occupied.code !== 0) {
            candidatePort = candidate;
            break;
          }
          if (offset === 11999) throw new Error('No free candidate application port is available');
        }
        await this.releases.update(releaseKey, partnerId, { candidatePort });
        await ssh.mustExec(`rm -rf ${this.shellQuote(releaseDir)} && mkdir -p ${this.shellQuote(releaseDir)}`, 15_000);

        // First execution consumes the source snapshot. Once a built snapshot
        // exists (including after a retry), restore that immutable output and
        // never execute the build command again.
        if (!release.artifactFileId || !release.artifactSha256) {
          const recovered = await this.releases.findStoredBuiltArtifact(release, partnerId);
          if (recovered) Object.assign(release, recovered);
        }
        const hasBuiltArtifact = Boolean(release.artifactFileId && release.artifactSha256);
        activeStep = 'build';
        await this.releases.recordEvent(releaseKey, partnerId, { step: 'build', state: 'running', message: hasBuiltArtifact ? 'Restoring previously built immutable artifact' : 'Preparing source artifact for build' });
        await this.releases.restoreReleaseArtifactOnGuest(release, hasBuiltArtifact, archivePath, ssh);

        const validationCommand = hasBuiltArtifact
          ? guestBuiltArchiveValidationCommand(archivePath)
          : guestArchiveValidationCommand(archivePath);
        const validation = await ssh.exec(validationCommand, hasBuiltArtifact ? BUILD_TIMEOUT_MS : 60_000, {
          enableGroqObserver: false,
        });
        if (validation.code !== 0 || !validation.out.trimEnd().endsWith(GUEST_ARCHIVE_VALIDATED)) {
          throw new Error(`Artifact validation failed: ${validation.out.slice(-500)}`);
        }
        await ssh.mustExec(
          `tar --no-same-owner --no-same-permissions ${stripArchiveTopLevel(release.stripTopLevel === true, hasBuiltArtifact) ? '--strip-components=1' : ''} -xzf ${this.shellQuote(archivePath)} -C ${this.shellQuote(releaseDir)} && rm -f ${this.shellQuote(archivePath)}`,
          120_000,
        );
        if (hasBuiltArtifact) {
          await this.releases.recordEvent(releaseKey, partnerId, { step: 'build', state: 'succeeded', message: 'Restored immutable build artifact without rebuilding' });
        }

        if (!hasBuiltArtifact && release.installCommand) {
          await this.releases.recordEvent(releaseKey, partnerId, { step: 'install', state: 'running', message: 'Running configured dependency installation command' });
          const installDirectory = release.rootDirectory
            ? `${releaseDir}/${release.rootDirectory}`
            : releaseDir;
          const npmCache = projectNpmCache(partnerId, release.projectId);
          output?.write(`$ ${release.installCommand}\n`, 'install');
          const install = await ssh.exec(
            `cd ${this.shellQuote(installDirectory)} && set -a && . ${this.shellQuote(envFilePath)} && set +a && mkdir -p ${this.shellQuote(npmCache)} && chmod 700 ${this.shellQuote(npmCache)} && export npm_config_cache=${this.shellQuote(npmCache)} npm_config_prefer_offline=true && ${release.installCommand}`,
            BUILD_TIMEOUT_MS,
            {
              enableGroqObserver: false,
              onLive: (event) => {
                if (event.kind === 'chunk') output?.write(event.text, 'install');
              },
            },
          );
          await output?.end();
          if (install.code !== 0) {
            await this.releases.recordEvent(releaseKey, partnerId, { step: 'install', state: 'failed', message: `Dependency installation failed with exit code ${install.code}; command output was withheld to protect environment secrets` });
            throw new Error(`Dependency installation failed with exit code ${install.code}; application output was withheld to protect environment secrets`);
          }
          await this.releases.recordEvent(releaseKey, partnerId, { step: 'install', state: 'succeeded', message: 'Dependencies installed successfully' });
        }

        if (!hasBuiltArtifact && release.buildCommand) {
          await this.releases.recordEvent(releaseKey, partnerId, { step: 'build', state: 'running', message: 'Running configured application build command' });
          const buildDirectory = release.rootDirectory
            ? `${releaseDir}/${release.rootDirectory}`
            : releaseDir;
          output?.write(`$ ${release.buildCommand}\n`, 'build');
          const build = await ssh.exec(
            `cd ${this.shellQuote(buildDirectory)} && set -a && . ${this.shellQuote(envFilePath)} && set +a && ${release.buildCommand}`,
            BUILD_TIMEOUT_MS,
            {
              enableGroqObserver: false,
              onLive: (event) => {
                if (event.kind === 'chunk') output?.write(event.text, 'build');
              },
            },
          );
          await output?.end();
          if (build.code !== 0) {
            throw new Error(`Release build failed with exit code ${build.code}; application output was withheld to protect environment secrets`);
          }
        }

        if (!hasBuiltArtifact && release.outputDirectory) {
          const outputBase = release.rootDirectory
            ? `${releaseDir}/${release.rootDirectory}`
            : releaseDir;
          const outputPath = `${outputBase}/${release.outputDirectory}`;
          const outputCheck = await ssh.exec(
            `test -d ${this.shellQuote(outputPath)} && test -n "$(find ${this.shellQuote(outputPath)} -mindepth 1 -maxdepth 1 -print -quit)"`,
            10_000,
            { enableGroqObserver: false },
          );
          if (outputCheck.code !== 0) {
            throw new Error(`Configured output directory '${release.outputDirectory}' does not exist or is empty after the build`);
          }
        }

        if (!hasBuiltArtifact) {
          // Freeze the exact post-build filesystem into cluster storage. A retry or
          // rollback will restore these bytes rather than rebuilding source.
          const builtArchivePath = `/tmp/deplogram-${releaseKey}.release.tar.gz`;
          try {
            await ssh.mustExec(
              guestArtifactArchiveCommand(releaseDir, builtArchivePath),
              120_000,
            );
            const artifactValidation = await ssh.exec(guestBuiltArchiveValidationCommand(builtArchivePath), BUILD_TIMEOUT_MS, {
              enableGroqObserver: false,
            });
            if (artifactValidation.code !== 0 || !artifactValidation.out.trimEnd().endsWith(GUEST_ARCHIVE_VALIDATED)) {
              throw new Error(`Artifact validation failed: ${artifactValidation.out.slice(-500)}`);
            }
            const artifactStartedAt = Date.now();
            const stored = await this.releases.storeBuiltArtifactOnGuest(release, partnerId, builtArchivePath, ssh);
            this.logger.log(`release artifact persisted: release=${releaseKey} bytes=${stored.artifactBytes} elapsedMs=${Date.now() - artifactStartedAt}`);
            Object.assign(release, stored);
            await this.releases.recordEvent(releaseKey, partnerId, { step: 'build', state: 'succeeded', message: 'Immutable build artifact stored and checksum verified' });
          } finally {
            await ssh.exec(`rm -f ${this.shellQuote(builtArchivePath)}`, 10_000, { enableGroqObserver: false }).catch(() => undefined);
          }
        }
      }

      activeStep = 'runtime';
      await this.releases.recordEvent(releaseKey, partnerId, { step: 'runtime', state: 'running', message: 'Starting candidate application process' });
      const runDirectory = release.rootDirectory
        ? `${releaseDir}/${release.rootDirectory}`
        : releaseDir;
      const start = `cd ${this.shellQuote(runDirectory)} && set -a && . ${this.shellQuote(envFilePath)} && set +a && export PORT=${candidatePort} NODE_ENV=production && ${release.startCommand}`;
      if (!candidateAlreadyHealthy) {
        await ssh.mustExec(
          `nohup sh -lc ${this.shellQuote(start)} > ${this.shellQuote(logPath)} 2>&1 < /dev/null & echo $! > ${this.shellQuote(pidPath)}`,
          15_000,
        );
      }

      const healthUrl = `http://${healthHost}:${candidatePort}${release.healthPath || '/'}`;
      let healthy = false;
      const healthDeadline = Date.now() + 60_000;
      while (Date.now() < healthDeadline) {
        const probe = await ssh.exec(
          `curl -fsS --max-time 2 ${this.shellQuote(healthUrl)} >/dev/null`,
          5_000,
          { enableGroqObserver: false },
        );
        if (probe.code === 0) {
          healthy = true;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
      if (!healthy) {
        throw new Error('Candidate release failed its health check; application output was withheld to protect environment secrets');
      }
      await this.releases.recordEvent(releaseKey, partnerId, { step: 'runtime', state: 'succeeded', message: 'Candidate passed its configured health check' });

      const hmacSecret = aes256GcmDecrypt(
        node.agentHmacSecret,
        this.config.get<string>('ONBOARD_ENC_KEY', ''),
      );
      edgeAdapter = this.adapters.forNode({
        id: String(node._id ?? node.id),
        provider: node.provider,
        agentUrl: node.agentUrl,
        hmacSecret,
      });
      edgeRef = {
        instanceId: String(instance._id ?? instance.id),
        nodeId: String(node._id ?? node.id),
        provider: node.provider,
        externalId: instance.providerRef ?? instance.id,
      };
      if (typeof edgeAdapter.setInstanceRoutes !== 'function') {
        throw new Error('The configured node adapter does not support atomic site-route updates');
      }

      const nextRoutes = originalRoutes.filter((route) => route.label !== routeLabel);
      if (nextRoutes.length >= MAX_ROUTES_PER_INSTANCE) {
        throw new Error(`This cluster has reached its ${MAX_ROUTES_PER_INSTANCE}-project route limit. Upgrade the cluster plan or remove an existing project.`);
      }
      nextRoutes.push({
        label: routeLabel,
        originPort: candidatePort,
        customDomains: Array.isArray(release.customDomains) ? release.customDomains : [],
      });
      const edgePayload = (routes: SiteRoute[]) =>
        routes.map((route) => ({
          label: route.label,
          originPort: route.originPort,
          hosts: hostsForRoute(route, instance.hostname, node.ip, node.ipv6),
        }));

      activeStep = 'deploy';
      await this.releases.recordEvent(releaseKey, partnerId, { step: 'deploy', state: 'running', message: 'Switching production traffic to the healthy candidate' });
      activationAttempted = true;
      await edgeAdapter.setInstanceRoutes(edgeRef, edgePayload(nextRoutes));

      // Commit the production pointer only after the edge accepts the candidate.
      const committed = await InstanceModel.findOneAndUpdate(
        {
          _id: instance._id,
          partnerId,
          status: InstanceStatus.RUNNING,
          deletedAt: null,
          deplogramPendingReleaseId: releaseKey,
        },
        {
          $set: {
            // Retain the legacy instance pointer as the most recently activated
            // release for backwards-compatible dashboards. Per-project active
            // state is stored separately in deplogramProjectRoutes.
            deplogramActiveReleaseId: releaseKey,
            deplogramActiveReleasePort: candidatePort,
            routes: nextRoutes,
            webOriginPort: nextRoutes.find((route) => route.label === 'web')?.originPort ?? lockedInstance.webOriginPort ?? 80,
            deplogramPendingReleaseId: null,
            updatedAt: new Date(),
          },
        },
        { new: true },
      ).lean();
      if (!committed) throw new Error('Cluster route table changed during activation; restoring the previous edge route');
      await this.releases.activateProjectRoute(partnerId, release.projectId, releaseKey, candidatePort);

      await this.releases.update(releaseKey, partnerId, {
        status: 'ACTIVE',
        activatedAt: new Date(),
        error: null,
      });
      await this.releases.recordEvent(releaseKey, partnerId, { step: 'deploy', state: 'succeeded', message: 'Production traffic switched successfully' });
      if (previousReleaseId) {
        await this.releases.update(previousReleaseId, partnerId, {
          status: 'SUPERSEDED',
          supersededAt: new Date(),
        }).catch((metadataError) => {
          this.logger.warn(`Could not mark previous release ${previousReleaseId} as superseded: ${(metadataError as Error).message}`);
        });
      }
      if (previousReleaseId && previousReleasePort) {
        const previousPid = `/opt/nairacloud/deplogram/releases/${previousReleaseId}/app.pid`;
        await ssh.exec(
          `if [ -s ${this.shellQuote(previousPid)} ]; then kill "$(cat ${this.shellQuote(previousPid)})" 2>/dev/null || true; fi`,
          10_000,
          { enableGroqObserver: false },
        ).catch(() => undefined);
      }
      this.logger.log(`Deplogram release activated: deployment=${release.deploymentId} instance=${String(instance._id ?? instance.id)} port=${candidatePort}`);
    } catch (error) {
      // Compensating transaction: restore the old edge config before clearing
      // the lock. The old process is never stopped by a failed candidate.
      let safeToStopCandidate = !activationAttempted;
      let recoveryFailed = false;
      if (activationAttempted && edgeAdapter && edgeRef) {
        try {
          const oldPayload = previousRoutes.map((route: SiteRoute) => ({
            label: route.label,
            originPort: route.originPort,
            hosts: hostsForRoute(route, instance.hostname, node.ip, node.ipv6),
          }));
          await edgeAdapter.setInstanceRoutes(edgeRef, oldPayload);
          safeToStopCandidate = true;
          await InstanceModel.updateOne(
            { _id: instance._id, partnerId, $or: [{ deplogramPendingReleaseId: releaseKey }, { deplogramActiveReleaseId: releaseKey }] },
            {
              $set: {
                routes: previousRoutes,
                deplogramActiveReleaseId: previousInstanceReleaseId,
                deplogramActiveReleasePort: previousInstanceReleasePort,
                deplogramPendingReleaseId: null,
                updatedAt: new Date(),
              },
            },
          );
        } catch (recoveryError) {
          recoveryFailed = true;
          this.logger.error(`CRITICAL: release activation recovery failed for ${releaseKey}: ${(recoveryError as Error).message}`);
        }
      } else {
        await InstanceModel.updateOne(
          { _id: instance._id, partnerId, deplogramPendingReleaseId: releaseKey },
          { $set: { deplogramPendingReleaseId: null, updatedAt: new Date() } },
        );
      }
      if (ssh && safeToStopCandidate) {
        await ssh.exec(`if [ -f ${this.shellQuote(pidPath)} ]; then kill "$(cat ${this.shellQuote(pidPath)})" 2>/dev/null || true; fi`, 10_000, { enableGroqObserver: false }).catch(() => undefined);
      }
      if (!recoveryFailed) {
        await this.releases.clearPendingProjectRoute(partnerId, release.projectId, releaseKey).catch(() => undefined);
      }
      const message = error instanceof Error ? error.message : String(error);
      await this.releases.recordEvent(releaseKey, partnerId, { step: activeStep, state: isFinalAttempt ? 'failed' : 'running', message: recoveryFailed ? 'Activation failed and automatic route recovery needs operator attention' : isFinalAttempt ? 'Deployment failed; the previous production release was preserved' : 'Deployment attempt failed; retry scheduled' }).catch(() => undefined);
      await this.releases.update(releaseKey, partnerId, {
        status: recoveryFailed && isFinalAttempt
          ? 'RECOVERY_REQUIRED'
          : isFinalAttempt
            ? 'FAILED'
            : 'RETRYING',
        error: message.slice(0, 2000),
      });
      throw error;
    } finally {
      await output?.end().catch(() => undefined);
      if (heartbeatTimer) clearInterval(heartbeatTimer);
      ssh?.end();
    }
  }

  private candidatePort(seed: string): number {
    let hash = 2166136261;
    for (const char of seed) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
    return 31000 + (hash >>> 0) % 12000;
  }

  private shellQuote(value: string): string {
    return `'${value.replace(/'/g, "'\\''")}'`;
  }

  private async getBuild(buildId: string): Promise<any> {
    return BuildJobModel.findById(buildId)
      .lean()
      .then((b) => b ?? null);
  }

  private async provisionOrRebuildBuildInstance(build: any, planId: string, existing: any): Promise<string> {
    if (existing?.providerRef) {
      return this.rebuildInstance(String(existing._id), build.partnerId, planId, build.image || 'ubuntu-22.04');
    }
    if (existing) {
      const target = String(existing._id);
      await this.provisioning.provision(target);
      return target;
    }
    const instance = await InstanceModel.create({
      userId: build.partnerId,
      organizationId: build.partnerId,
      partnerId: build.partnerId,
      planId: planId,
      deploymentId: build.deploymentId,
      branch: build.branch,
      ref: build.ref,
      partnerBuild: true,
      hostname: build.deploymentId
        ? `deploy-${build.deploymentId.slice(0, 12)}`
        : `deploy-${build._id.slice(0, 12)}`,
      image: build.image || 'ubuntu-22.04',
      authMethod: 'password',
      status: InstanceStatus.CREATING,
    });
    const instanceId = String(instance._id);
    await this.updateBuild(String(build._id), { instanceId });
    await this.provisioning.provision(instanceId);
    return instanceId;
  }

  private async rebuildInstance(
    instanceId: string,
    partnerId: string,
    planId: string,
    image: string,
  ): Promise<string> {
    const target = await InstanceModel.updateOne(
      { _id: instanceId, partnerId, deletedAt: null },
      { $set: { planId, image, status: InstanceStatus.CREATING, updatedAt: new Date() } },
    );
    if (target.matchedCount !== 1) throw new Error('Build target not found for this partner');
    await this.provisioning.rebuild(instanceId, image);
    return instanceId;
  }

  private async waitForInstanceReady(instanceId: string, partnerId: string): Promise<any> {
    const start = Date.now();
    while (Date.now() - start < INSTANCE_READY_TIMEOUT_MS) {
      const inst = (await InstanceModel.findOne({
        _id: instanceId,
        partnerId,
        deletedAt: null,
      }).lean()) as any;
      if (inst && inst.status === InstanceStatus.RUNNING) {
        return inst;
      }
      await new Promise((r) => setTimeout(r, INSTANCE_READY_POLL_MS));
    }
    return null;
  }

  private async executeBuild(build: any, instance: any): Promise<void> {
    const rootPassword = this.decryptRootPassword(instance);
    if (!rootPassword) {
      await this.failBuild(build.id, 'Could not decrypt root password for instance');
      return;
    }

    const stream = await this.logs.createStream({
      partnerId: build.partnerId,
      deploymentId: build.deploymentId,
      title: `Build ${build.deploymentId || build._id} (${build.branch || 'main'})`,
    });
    build.logStreamId = stream.streamId;

    const buildCommand = build.command || 'npm ci && npm run build';
    this.logger.log(`build command for build=${build.id}: ${buildCommand}`);

    const node = instance.nodeId ? await NodeModel.findById(instance.nodeId).lean<{ ip?: string; sshPort?: number } | null>() : null;
    if (instance.nodeId && !node) {
      await this.failBuild(build.id, 'The cluster guest node is unavailable');
      return;
    }
    const ssh = new SshSession();
    await ssh.connect({
      ...guestSshEndpoint(instance, node),
      user: 'root',
      password: rootPassword,
      timeoutMs: BUILD_TIMEOUT_MS,
    });

    const stdoutChunks: string[] = [];
    let flushTimer: NodeJS.Timeout | null = null;

    const flush = async () => {
      if (flushTimer) clearTimeout(flushTimer);
      flushTimer = null;
      const text = stdoutChunks.join('');
      if (text) {
        stdoutChunks.length = 0;
        await this.logs.appendChunk(stream.streamId, text);
      }
    };

    const buildExecution = ssh.exec(buildCommand, BUILD_TIMEOUT_MS, {
      onLive: (event: SshLiveEvent) => {
        if (event.kind === 'chunk') {
          stdoutChunks.push(event.text);
          if (flushTimer) clearTimeout(flushTimer);
          flushTimer = setTimeout(flush, 1500);
        }
      },
    });

    await this.updateBuild(build.id, { status: 'RUNNING', startedAt: new Date() });

    // Mark the instance RUNNING so it is visible/hosted; the build output
    // arrives live through the SSE stream.
    await InstanceModel.updateOne(
      { _id: instance._id, deletedAt: null },
      { $set: { status: InstanceStatus.RUNNING, updatedAt: new Date() } },
    );

    let success = false;
    let exitCode = 0;
    let error: string | null = null;

    try {
      const result = await buildExecution;
      stdoutChunks.push(result.out);
      await flush();
      exitCode = result.code;
      success = exitCode === 0;
    } catch (err) {
      error = (err as Error).message;
      success = false;
    }

    if (success) {
      try {
        const charge = await this.billing.createDeploymentCharge({
          partnerId: build.partnerId,
          instanceId: instance._id,
          deploymentId: build.deploymentId,
          planName: build.plan.name,
          cpu: build.plan.cpu,
          ramMb: build.plan.ramMb,
          storageGb: build.plan.storageGb,
          priceNgn: build.plan.priceNgn,
          partnerEmail: build.partnerEmail,
          partnerName: build.partnerName,
        });
        this.logger.log(`charge ${charge.id} for build=${build.id}`);
      } catch (err) {
        this.logger.warn(`partner charge failed for build=${build.id}: ${(err as Error).message}`);
      }
      await this.updateBuild(build.id, {
        status: 'SUCCESS',
        exitCode: 0,
        completedAt: new Date(),
        stdout: stdoutChunks.join(''),
      });
    } else {
      await InstanceModel.updateOne(
        { _id: instance._id, deletedAt: null },
        { $set: { status: InstanceStatus.ERROR, errorMessage: error, updatedAt: new Date() } },
      );
      await this.updateBuild(build.id, {
        status: 'FAILED',
        exitCode,
        error,
        completedAt: new Date(),
        stdout: stdoutChunks.join(''),
      });
    }
  }

  private decryptRootPassword(instance: any): string | null {
    if (!instance.rootPasswordEnc) {
      return null;
    }
    try {
      return aes256GcmDecrypt(instance.rootPasswordEnc, process.env.ONBOARD_ENC_KEY || '');
    } catch {
      return null;
    }
  }

  private async failBuild(buildId: string, error: string): Promise<void> {
    await this.updateBuild(buildId, { status: 'FAILED', error, completedAt: new Date() });
  }

  private async updateBuild(buildId: string, updates: Partial<any>): Promise<void> {
    await BuildJobModel.updateOne(
      { _id: buildId },
      { $set: { updatedAt: new Date(), ...updates } },
    );
  }
}
