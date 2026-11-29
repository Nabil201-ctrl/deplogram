import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { Job } from 'bullmq';
import { JOBS, QUEUES } from '@nairacloud/common';
import { aes256GcmDecrypt } from '@nairacloud/common';
import { BuildJobModel, InstanceModel, InstanceStatus, PlanModel } from '@nairacloud/mongoose';
import { SshSession, SshLiveEvent } from '../nodes/onboarding/ssh-executor';
import { ProvisioningService } from '../provisioning/provisioning.service';
import { LogsService } from '../logs/logs.service';
import { BillingService } from '../billing/billing.service';

const BUILD_TIMEOUT_MS = 300_000;
const INSTANCE_READY_TIMEOUT_MS = 300_000;
const INSTANCE_READY_POLL_MS = 2_000;

@Processor(QUEUES.BUILDS, { concurrency: 10 })
export class BuildQueueProcessor extends WorkerHost {
  private readonly logger = new Logger(BuildQueueProcessor.name);

  constructor(
    private readonly provisioning: ProvisioningService,
    private readonly logs: LogsService,
    private readonly billing: BillingService,
  ) {
    super();
  }

  async process(job: Job<{ buildId: string; instanceId?: string }>): Promise<void> {
    const { buildId, instanceId: inputInstanceId } = job.data;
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

    let instanceId = inputInstanceId || build.instanceId;
    let instance = instanceId
      ? await InstanceModel.findOne({ _id: instanceId, deletedAt: null }).lean()
      : null;

    if (!instance || !InstanceStatus.RUNNING) {
      this.logger.log(`ensuring instance for build=${buildId}`);
      instanceId = await this.provisionOrRebuildBuildInstance(build, String(build.plan._id));
      instance = await this.waitForInstanceReady(instanceId);
      if (!instance) {
        await this.failBuild(buildId, 'Instance failed to become ready');
        return;
      }
    } else {
      instance = (await InstanceModel.findOne({ _id: instanceId, deletedAt: null }).lean()) as any;
    }

    await this.executeBuild(build, instance);
  }

  private async getBuild(buildId: string): Promise<any> {
    return BuildJobModel.findById(buildId)
      .lean()
      .then((b) => b ?? null);
  }

  private async provisionOrRebuildBuildInstance(build: any, planId: string): Promise<string> {
    if (build.instanceId) {
      return this.rebuildInstance(build.instanceId, planId, build.image);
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
    await this.provisioning.provision(instance._id.toString());
    return instance._id.toString();
  }

  private async rebuildInstance(
    instanceId: string,
    planId: string,
    image: string,
  ): Promise<string> {
    await InstanceModel.updateOne(
      { _id: instanceId, deletedAt: null },
      { $set: { planId, image, status: InstanceStatus.CREATING, updatedAt: new Date() } },
    );
    await this.provisioning.rebuild(instanceId, image);
    return instanceId;
  }

  private async waitForInstanceReady(instanceId: string): Promise<any> {
    const start = Date.now();
    while (Date.now() - start < INSTANCE_READY_TIMEOUT_MS) {
      const inst = (await InstanceModel.findOne({
        _id: instanceId,
        deletedAt: null,
      }).lean()) as any;
      if (inst && InstanceStatus.RUNNING) {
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

    const ssh = new SshSession();
    await ssh.connect({
      host: instance.ip,
      port: instance.sshPort ?? 22,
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

    ssh.exec(buildCommand, BUILD_TIMEOUT_MS, {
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
      const result = await ssh.exec(buildCommand, BUILD_TIMEOUT_MS);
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
