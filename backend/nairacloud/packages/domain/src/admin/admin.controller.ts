import {
  Body,
  Controller,
  Delete,
  Get,
  Logger,
  Param,
  Patch,
  Post,
  Query,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ConfigService } from '@nestjs/config';
import { createHash } from 'crypto';
import { readFileSync } from 'fs';
import { ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  IsArray,
  IsBoolean,
  IsIn,
  IsNumber,
  IsOptional,
  IsString,
  Min,
  MinLength,
} from 'class-validator';
import {
  AppError,
  Audit,
  CurrentUser,
  PaginationQueryDto,
  Roles,
  aes256GcmDecrypt,
  paginationMeta,
  type AuthenticatedUser,
} from '@nairacloud/common';
import {
  AgentReleaseModel,
  AuditLogModel,
  InstanceModel,
  InstanceStatus,
  NodeModel,
  PaymentModel,
  PlanModel,
  PlanStatus,
  SubscriptionModel,
  UsageMetricModel,
  UserModel,
  UserStatus,
} from '@nairacloud/mongoose';
import { REDIS_KEYS, STATUS_CACHE_TTL_SECONDS } from '@nairacloud/common';
import { NodesService } from '../nodes/nodes.service';
import { NodeOnboardingService } from '../nodes/onboarding/node-onboarding.service';
import { OnboardNodeDto } from '../nodes/onboarding/onboard-node.dto';
import { ProbeNodeDto } from '../nodes/onboarding/probe-node.dto';
import { InstancesService, platformWebsiteUrl } from '../instances/instances.service';
import { publicizeRoutes, normalizeRoutes } from '../instances/site-routes';
import { planAllocationMode } from '../plans/allocation-mode';
import { PlansService } from '../plans/plans.service';
import { ClustersService } from '../clusters/clusters.service';
import { BillingService } from '../billing/billing.service';
import { StatusPageService } from '../status-page/status-page.service';
import { AbuseService } from '../abuse/abuse.service';
import { AuditLogService } from '../audit-log/audit-log.service';
import { NotificationsService } from '../notifications/notifications.service';
import { LogsService } from '../logs/logs.service';
import { SettingsService } from '../settings/settings.service';
import { AdapterRegistry, AgentClient } from '@nairacloud/provider-adapter';
import { SchedulerService } from '../scheduler/scheduler.service';
import { ProvisioningService } from '../provisioning/provisioning.service';
import { AgentAuthService } from '../cs-agent/agent-auth.service';
import { injectRedis } from '../redis/redis.module';
import { SshSession } from '../nodes/onboarding/ssh-executor';
import type Redis from 'ioredis';

function resolveAgentCa(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  if (raw.includes('BEGIN CERTIFICATE') || raw.includes('BEGIN PRIVATE')) return raw;
  try {
    return readFileSync(raw, 'utf8');
  } catch {
    return undefined;
  }
}

class CreateAgentReleaseDto {
  @IsString()
  @MinLength(1)
  version!: string;

  @IsOptional()
  @IsString()
  notes?: string;

  @IsOptional()
  @IsString()
  sha256?: string;
}

class AgentRedeployDto {
  @IsOptional()
  @IsString()
  version?: string;

  @IsOptional()
  @IsString()
  releaseId?: string;
}

class MoveDto {
  @IsString()
  targetNodeId!: string;
}

class IncidentDto {
  @IsString() title!: string;
  @IsString() component!: string;
  @IsString() status!: string;
  @IsOptional() @IsString() message?: string;
}

class QuarantineInstanceDto {
  @IsString()
  @MinLength(3)
  reason!: string;

  /**
   * Appeal window in days. Omitted defaults to 2; 0 (or negative) means an
   * indefinite quarantine lifted only by an operator.
   */
  @IsOptional()
  @IsNumber()
  durationDays?: number;
}

class AbuseResolveDto {
  /**
   * Resolution verdict. Optional so a bare "dismiss / mark resolved" works
   * (the admin UI posts an empty body); it defaults to RESOLVED in the handler.
   */
  @IsOptional()
  @IsString()
  @IsIn(['RESOLVED', 'DISMISSED'])
  status?: 'RESOLVED' | 'DISMISSED';

  @IsOptional()
  @IsString()
  @IsIn(['none', 'suspendInstance', 'suspendAccount', 'terminateAccount'])
  action?: 'none' | 'suspendInstance' | 'suspendAccount' | 'terminateAccount';
}

class UnboardNodeDto {
  @IsOptional()
  @IsString()
  notes?: string;
}

class TogglePrivateNodeDto {
  @IsOptional()
  @IsString()
  notes?: string;
}

class SetPrivateAllowlistDto {
  /** User emails allowed to auto-schedule onto this private node. */
  @IsArray()
  @IsString({ each: true })
  emails!: string[];

  @IsOptional()
  @IsString()
  notes?: string;
}

class SetNodePurposeDto {
  /** Administrative purpose label for the node. */
  @IsIn(['public', 'partner', 'private', 'dedicated'])
  purpose!: 'public' | 'partner' | 'private' | 'dedicated';

  @IsOptional()
  @IsString()
  notes?: string;
}

class SetNodeContainerizationDto {
  /** true = Docker/DinD pool only; false = no-Docker pool only. */
  @IsBoolean()
  allowsContainerization!: boolean;

  @IsOptional()
  @IsString()
  notes?: string;
}

class PlanPatchDto {
  @IsOptional() @IsNumber() @Min(0) cpu?: number;
  @IsOptional() @IsNumber() @Min(0) ramMb?: number;
  @IsOptional() @IsNumber() @Min(0) storageGb?: number;
  @IsOptional() @IsNumber() @Min(0) priceNgn?: number;
  @IsOptional() status?: PlanStatus;
  @IsOptional() @IsString() description?: string;
  @IsOptional() @IsBoolean() dedicated?: boolean;
  @IsOptional() @IsIn(['automatic', 'manual']) allocationMode?: 'automatic' | 'manual';
  @IsOptional() @IsNumber() @Min(0) includedActiveUsers?: number;
  @IsOptional() @IsNumber() @Min(0) perActiveUserNgn?: number;
  @IsOptional() @IsNumber() @Min(0) includedTrafficGb?: number;
  @IsOptional() @IsNumber() @Min(0) perTrafficGbNgn?: number;
  @IsOptional() @IsNumber() @Min(0) perExtraCpuNgn?: number;
  @IsOptional() @IsNumber() @Min(0) perExtraRamGbNgn?: number;
  @IsOptional() @IsNumber() @Min(0) perExtraStorageGbNgn?: number;
}

class PlanCreateDto {
  @IsString() name!: string;
  @IsOptional() @IsString() slug?: string;
  @IsOptional() @IsString() description?: string;
  @IsNumber() @Min(0) cpu!: number;
  @IsNumber() @Min(0) ramMb!: number;
  @IsNumber() @Min(0) storageGb!: number;
  @IsNumber() @Min(0) priceNgn!: number;
  @IsOptional() status?: PlanStatus;
  @IsOptional() @IsBoolean() dedicated?: boolean;
  @IsOptional() @IsIn(['automatic', 'manual']) allocationMode?: 'automatic' | 'manual';
  @IsOptional() @IsNumber() @Min(0) includedActiveUsers?: number;
  @IsOptional() @IsNumber() @Min(0) perActiveUserNgn?: number;
  @IsOptional() @IsNumber() @Min(0) includedTrafficGb?: number;
  @IsOptional() @IsNumber() @Min(0) perTrafficGbNgn?: number;
  @IsOptional() @IsNumber() @Min(0) perExtraCpuNgn?: number;
  @IsOptional() @IsNumber() @Min(0) perExtraRamGbNgn?: number;
  @IsOptional() @IsNumber() @Min(0) perExtraStorageGbNgn?: number;
}

class AllocateInstanceDto {
  @IsString()
  @MinLength(1)
  nodeId!: string;
}

class AppCreateDto {
  @IsString() name!: string;
  @IsOptional() @IsString() slug?: string;
  @IsIn(['support', 'dev-tool', 'ai', 'website']) category!:
    'support' | 'dev-tool' | 'ai' | 'website';
  @IsOptional() @IsString() icon?: string;
  @IsOptional() @IsString() description?: string;
  @IsOptional() @IsString() dockerCompose?: string;
  @IsNumber() @Min(256) minRam!: number;
  @IsNumber() @Min(256) recommendedRam!: number;
  @IsNumber() @Min(1) minDisk!: number;
  @IsNumber() @Min(1) defaultPort!: number;
  @IsOptional() @IsArray() envVars?: unknown[];
  @IsOptional() @IsArray() dependencies?: unknown[];
  @IsOptional() @IsIn(['DRAFT', 'ACTIVE', 'DISABLED']) status?: 'DRAFT' | 'ACTIVE' | 'DISABLED';
}

class AppPatchDto {
  @IsOptional() @IsString() name?: string;
  @IsOptional() @IsIn(['support', 'dev-tool', 'ai', 'website']) category?:
    'support' | 'dev-tool' | 'ai' | 'website';
  @IsOptional() @IsString() icon?: string;
  @IsOptional() @IsString() description?: string;
  @IsOptional() @IsString() dockerCompose?: string;
  @IsOptional() @IsNumber() @Min(256) minRam?: number;
  @IsOptional() @IsNumber() @Min(256) recommendedRam?: number;
  @IsOptional() @IsNumber() @Min(1) minDisk?: number;
  @IsOptional() @IsNumber() @Min(1) defaultPort?: number;
  @IsOptional() @IsArray() envVars?: unknown[];
  @IsOptional() @IsArray() dependencies?: unknown[];
  @IsOptional() @IsIn(['DRAFT', 'ACTIVE', 'DISABLED']) status?: 'DRAFT' | 'ACTIVE' | 'DISABLED';
}

class CreateCsAgentKeyDto {
  @IsString()
  @MinLength(1)
  name!: string;
}

@ApiTags('Admin')
@ApiCookieAuth('access-cookie')
@Roles('ADMIN')
@Controller('admin')
export class AdminController {
  private readonly logger = new Logger(AdminController.name);

  constructor(
    @injectRedis() private readonly redis: Redis,
    private readonly nodes: NodesService,
    private readonly nodeOnboarding: NodeOnboardingService,
    private readonly instances: InstancesService,
    private readonly plans: PlansService,
    private readonly clusters: ClustersService,
    private readonly billing: BillingService,
    private readonly status: StatusPageService,
    private readonly abuse: AbuseService,
    private readonly audit: AuditLogService,
    private readonly notifications: NotificationsService,
    private readonly settings: SettingsService,
    private readonly adapters: AdapterRegistry,
    private readonly scheduler: SchedulerService,
    private readonly provisioning: ProvisioningService,
    private readonly config: ConfigService,
    private readonly logs: LogsService,
    private readonly csAgentKeys: AgentAuthService,
  ) {}

  @Get('overview')
  @ApiOperation({ summary: 'Control-plane snapshot for the admin home' })
  async overview() {
    const cached = await this.redis.get(REDIS_KEYS.adminOverview);
    if (cached) return JSON.parse(cached);

    const [users, instances, running, pendingOrders, nodes, payments] = await Promise.all([
      UserModel.countDocuments({ status: 'ACTIVE' }),
      InstanceModel.countDocuments({ deletedAt: null, status: { $ne: 'DELETED' } }),
      InstanceModel.countDocuments({ status: 'RUNNING' }),
      InstanceModel.countDocuments({
        deletedAt: null,
        status: { $in: [InstanceStatus.CREATING, InstanceStatus.WAITLISTED] },
      }),
      (await NodeModel.find().lean()) as any[],
      PaymentModel.aggregate(
        [
          {
            $match: {
              status: 'SUCCESS',
              createdAt: { $gte: new Date(Date.now() - 86400_000) },
            },
          },
          {
            $group: {
              _id: null as string | null,
              sum: { $sum: '$amountNgn' },
              count: { $sum: 1 },
            },
          },
        ],
        { auto: true },
      ),
    ]);
    const agg = payments[0] as { sum?: number; count?: number } | undefined;
    const payload = {
      users,
      instances,
      running,
      pendingOrders,
      nodes: nodes.map((n) => ({
        id: n._id,
        name: n.name,
        status: n.status,
        allocatedRamMb: n.allocatedRamMb,
        totalRamMb: n.totalRamMb,
        usedRamMb: (n.lastHeartbeatMeta as { usedRamMb?: number } | null)?.usedRamMb ?? null,
      })),
      revenue24hNgn: agg?.sum ?? 0,
      payments24h: agg?.count ?? 0,
    };
    await this.redis.set(
      REDIS_KEYS.adminOverview,
      JSON.stringify(payload),
      'EX',
      STATUS_CACHE_TTL_SECONDS,
    );
    return payload;
  }

  @Get('nodes')
  listNodes() {
    return this.nodes.list();
  }

  @Post('nodes/onboard')
  @Audit({ action: 'node.onboard', resource: 'Node' })
  @ApiOperation({
    summary:
      'Onboard a raw VPS. SSHes in, installs Docker + the node agent, builds the bootstrap images, and puts the node online for sales.',
  })
  onboard(@Body() dto: OnboardNodeDto) {
    return this.nodeOnboarding.onboard(dto);
  }

  @Post('nodes/probe')
  @ApiOperation({
    summary:
      'Connect to a server by IP + SSH, detect CPU/RAM/storage/OS/arch + ping, and return the best sell plan / use case before onboarding.',
  })
  probe(@Body() dto: ProbeNodeDto) {
    return this.nodeOnboarding.probe(dto);
  }

  @Get('nodes/:id')
  async node(@Param('id') id: string) {
    const node = await this.nodes.get(id);
    if (!node) throw new AppError('NOT_FOUND', 'Node not found', 404);
    return node;
  }

  @Post('nodes/:id/drain')
  @Audit({ action: 'node.drain', resource: 'Node' })
  drain(@Param('id') id: string) {
    return this.nodes.drain(id);
  }

  @Post('nodes/:id/maintenance')
  @Audit({ action: 'node.maintenance', resource: 'Node' })
  maintenance(@Param('id') id: string) {
    return this.nodes.maintenance(id);
  }

  @Post('nodes/:id/restart-agent')
  @Audit({ action: 'node.restart_agent', resource: 'Node' })
  @ApiOperation({
    summary:
      'Roll the node agent forward to a stored release. Tries HMAC redeploy first; if the agent is unreachable, pushes the binary over SSH and restarts the unit. Running instances are never restarted or destroyed.',
  })
  async restartAgent(@Param('id') id: string, @Body() dto: AgentRedeployDto) {
    const node = (await NodeModel.findOne({ _id: id }).lean()) as any;
    if (!node) throw new AppError('NOT_FOUND', 'Node not found', 404);
    const release = await this.pickAgentRelease(dto);
    const encKey = this.config.get<string>('ONBOARD_ENC_KEY', '');
    const adapter = this.adapters.forNode({
      id: String(node._id),
      provider: node.provider,
      agentUrl: node.agentUrl ?? undefined,
      hmacSecret: node.agentHmacSecret ? aes256GcmDecrypt(node.agentHmacSecret, encKey) : undefined,
    });

    let result: { ok: boolean; action?: string; version?: string; via?: string };
    let httpErr: unknown;
    try {
      result = {
        ...(await adapter.redeployAgent({
          version: release.version,
          releaseId: String(release._id),
          sha256: release.sha256,
        })),
        via: 'http',
      };
    } catch (err) {
      httpErr = err;
      this.logger.warn(
        `HTTP redeploy failed for ${node.name}: ${err instanceof Error ? err.message : String(err)}; trying SSH`,
      );
      result = await this.redeployAgentOverSsh(node, release, encKey);
    }

    await NodeModel.updateOne({ _id: id }, { $set: { agentTargetVersion: release.version } });
    return {
      message: `Agent redeploy to ${release.version} started via ${result.via ?? 'http'}; the node swaps its binary in place and reboots only the agent process.`,
      nodeId: id,
      provider: node.provider,
      from: node.agentVersion ?? null,
      to: release.version,
      httpError: httpErr instanceof Error ? httpErr.message : httpErr ? String(httpErr) : undefined,
      ...result,
    };
  }

  /**
   * Push a stored AgentRelease binary over SSH, pin NODE_ID, and restart the
   * systemd unit. Used when the agent HTTP surface is down or HMAC-mismatched.
   */
  private async redeployAgentOverSsh(
    node: any,
    release: any,
    encKey: string,
  ): Promise<{ ok: boolean; action: string; version: string; via: string }> {
    if (!node.ip) {
      throw new AppError('FAILED_PRECONDITION', 'Node has no IP for SSH redeploy', 400);
    }
    if (!node.sshPasswordEnc && !node.sshKeyPrivateEnc) {
      throw new AppError(
        'FAILED_PRECONDITION',
        'HTTP redeploy failed and node has no SSH credentials for fallback',
        400,
      );
    }
    // Hydrated doc so BSON Binary becomes a real Buffer.
    const full = await AgentReleaseModel.findById(release._id).select('data sha256 version');
    const data = full?.data as unknown as Buffer | undefined;
    if (!full || !data?.length) {
      throw new AppError('NOT_FOUND', 'Agent release binary missing', 404);
    }
    const password = node.sshPasswordEnc
      ? aes256GcmDecrypt(node.sshPasswordEnc, encKey)
      : undefined;
    const privateKey = node.sshKeyPrivateEnc
      ? aes256GcmDecrypt(node.sshKeyPrivateEnc, encKey)
      : undefined;
    const passphrase = (node as { sshKeyPassphraseEnc?: string | null }).sshKeyPassphraseEnc
      ? aes256GcmDecrypt(String((node as { sshKeyPassphraseEnc: string }).sshKeyPassphraseEnc), encKey)
      : undefined;
    const session = new SshSession();
    try {
      await session.connect({
        host: String(node.ip),
        port: node.sshPort ?? 22,
        user: node.sshUser || 'root',
        password,
        privateKey,
        passphrase,
        timeoutMs: 45_000,
      });
      await session.exec('mkdir -p /opt/nairacloud /var/lib/nairacloud', 30_000, false);
      await session.writeFile('/opt/nairacloud/node-agent', data);
      const nodeId = String(node._id);
      // Install binary, pin NODE_ID into the unit + env file, reload + restart.
      const script = [
        'set -euo pipefail',
        'install -m 0755 /opt/nairacloud/node-agent /usr/local/bin/nairacloud-node-agent',
        `if [[ -f /opt/nairacloud/agent.env ]]; then`,
        `  grep -q '^NODE_ID=' /opt/nairacloud/agent.env && sed -i "s/^NODE_ID=.*/NODE_ID='${nodeId}'/" /opt/nairacloud/agent.env || echo "NODE_ID='${nodeId}'" >> /opt/nairacloud/agent.env`,
        `fi`,
        `UNIT=/etc/systemd/system/nairacloud-agent.service`,
        `if [[ -f "$UNIT" ]]; then`,
        `  if grep -q '^Environment=NODE_ID=' "$UNIT"; then sed -i "s/^Environment=NODE_ID=.*/Environment=NODE_ID=${nodeId}/" "$UNIT"; else sed -i "/^WorkingDirectory=/a Environment=NODE_ID=${nodeId}" "$UNIT"; fi`,
        `  systemctl daemon-reload`,
        `fi`,
        'systemctl restart nairacloud-agent.service || systemctl restart nairacloud-node-agent.service || true',
        'sleep 2',
        'curl -fsS --max-time 5 http://127.0.0.1:8443/agent/v1/health || curl -fsS --max-time 5 http://127.0.0.1:8443/health || true',
      ].join('\n');
      const r = await session.exec(script, 120_000, false);
      if (r.code !== 0) {
        throw new AppError(
          'INTERNAL',
          `SSH redeploy failed (${r.code}): ${r.out.slice(-800)}`,
          500,
        );
      }
      return { ok: true, action: 'ssh-swap', version: release.version, via: 'ssh' };
    } finally {
      session.end();
    }
  }

  private async pickAgentRelease(dto: AgentRedeployDto): Promise<any> {
    if (dto.releaseId) {
      const byId = (await AgentReleaseModel.findOne({ _id: dto.releaseId }).lean()) as any;
      if (!byId) throw new AppError('NOT_FOUND', 'Agent release not found', 404);
      return byId;
    }
    if (dto.version) {
      const byVersion = (await AgentReleaseModel.findOne({ version: dto.version }).lean()) as any;
      if (!byVersion)
        throw new AppError('NOT_FOUND', `No agent release with version ${dto.version}`, 404);
      return byVersion;
    }
    const active = (await AgentReleaseModel.findOne({ active: true }).lean()) as any;
    if (active) return active;
    const latest = (await AgentReleaseModel.findOne({}).sort({ createdAt: -1 }).lean()) as any;
    if (!latest) throw new AppError('NOT_FOUND', 'No agent release uploaded yet', 404);
    return latest;
  }

  @Get('agent-releases')
  @ApiOperation({ summary: 'List stored agent release binaries (metadata only).' })
  async listAgentReleases() {
    const rows = (await AgentReleaseModel.find({})
      .sort({ createdAt: -1 })
      .select('-data')
      .allowDiskUse(true)
      .lean()) as any[];
    return rows.map((r) => ({
      id: String(r._id),
      version: r.version,
      sha256: r.sha256,
      sizeBytes: r.sizeBytes ?? (r.data ? r.data.length : undefined),
      fileName: r.fileName,
      notes: r.notes,
      active: !!r.active,
      uploadedBy: r.uploadedBy,
      createdAt: r.createdAt,
    }));
  }

  @Post('agent-releases')
  @Audit({ action: 'agent_release.upload', resource: 'AgentRelease' })
  @ApiOperation({
    summary:
      'Upload an agent release binary (linux/amd64). Stored once and streamed to every node on redeploy; the agent verifies the sha256 before swapping.',
  })
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: 128 * 1024 * 1024 },
    }),
  )
  async uploadAgentRelease(
    @UploadedFile() file: { buffer: Buffer; size: number; originalname: string } | undefined,
    @Body() dto: CreateAgentReleaseDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    if (!file?.buffer?.length) {
      throw new AppError('VALIDATION', 'file (agent binary) is required', 400);
    }
    const sha256 = createHash('sha256').update(file.buffer).digest('hex');
    if (dto.sha256 && dto.sha256.trim().toLowerCase() !== sha256) {
      throw new AppError(
        'VALIDATION',
        `sha256 mismatch: uploaded ${sha256}, expected ${dto.sha256.trim().toLowerCase()}`,
        400,
      );
    }
    const existing = (await AgentReleaseModel.findOne({ version: dto.version }).lean()) as any;
    if (existing) {
      await AgentReleaseModel.updateOne(
        { _id: existing._id },
        {
          $set: {
            sha256,
            data: file.buffer,
            sizeBytes: file.size,
            fileName: file.originalname,
            notes: dto.notes,
            updatedAt: new Date(),
          },
        },
      );
      const updated = (await AgentReleaseModel.findOne({ _id: existing._id }).lean()) as any;
      return this.toAgentRelease(updated);
    }
    const created = await AgentReleaseModel.create({
      version: dto.version,
      sha256,
      sizeBytes: file.size,
      fileName: file.originalname,
      notes: dto.notes,
      uploadedBy: user?.id,
      active: false,
      data: file.buffer,
    });
    const saved = (await AgentReleaseModel.findById(created._id).lean()) as any;
    return this.toAgentRelease(saved ?? created.toObject());
  }

  private toAgentRelease(r: any) {
    return {
      id: String(r._id),
      version: r.version,
      sha256: r.sha256,
      sizeBytes: r.sizeBytes ?? (r.data ? r.data.length : undefined),
      fileName: r.fileName,
      notes: r.notes,
      active: !!r.active,
      createdAt: r.createdAt,
    };
  }

  @Post('agent-releases/:id/activate')
  @Audit({ action: 'agent_release.activate', resource: 'AgentRelease' })
  @ApiOperation({ summary: 'Mark a release as the default target for one-click agent updates.' })
  async activateAgentRelease(@Param('id') id: string) {
    const release = (await AgentReleaseModel.findOne({ _id: id }).lean()) as any;
    if (!release) throw new AppError('NOT_FOUND', 'Agent release not found', 404);
    await Promise.all([
      AgentReleaseModel.updateMany({ _id: { $ne: id } }, { $set: { active: false } }),
      AgentReleaseModel.updateOne({ _id: id }, { $set: { active: true, updatedAt: new Date() } }),
    ]);
    return { ...this.toAgentRelease(release), active: true };
  }

  @Delete('agent-releases/:id')
  @Audit({ action: 'agent_release.delete', resource: 'AgentRelease' })
  @ApiOperation({ summary: 'Delete a stored agent release binary.' })
  async deleteAgentRelease(@Param('id') id: string) {
    const release = (await AgentReleaseModel.findOne({ _id: id }).lean()) as any;
    if (!release) throw new AppError('NOT_FOUND', 'Agent release not found', 404);
    if (release.active) {
      throw new AppError(
        'VALIDATION',
        'Cannot delete the active release; activate another release first',
        400,
      );
    }
    await AgentReleaseModel.deleteOne({ _id: id });
    return { deleted: true, id, version: release.version };
  }

  @Post('nodes/:id/retry-onboard')
  @Audit({ action: 'node.retry_onboard', resource: 'Node' })
  @ApiOperation({
    summary:
      'Re-queue SSH onboard for an existing node using stored credentials (install Docker/agent again).',
  })
  retryOnboard(@Param('id') id: string) {
    return this.nodeOnboarding.retryOnboard(id);
  }

  @Post('nodes/:id/reconcile-containers')
  @Audit({ action: 'node.reconcile_containers', resource: 'Node' })
  @ApiOperation({
    summary:
      'Ask the node agent to enumerate live containers and raise the node allocated_* counters to cover them, so the scheduler never sells capacity already consumed by pre-existing instances.',
  })
  async reconcileContainers(@Param('id') id: string) {
    const node = (await NodeModel.findOne({ _id: id }).lean()) as any;
    if (!node) throw new AppError('NOT_FOUND', 'Node not found', 404);
    const adapter = this.adapters.forNode({
      id: String(node._id),
      provider: node.provider,
      agentUrl: node.agentUrl ?? undefined,
    });
    const containers = await adapter.listContainers();
    return this.nodes.reconcileContainers(String(node._id), containers);
  }

  @Delete('nodes/:id')
  @Audit({ action: 'node.unboard', resource: 'Node' })
  @ApiOperation({
    summary:
      'Permanently remove a node from the control plane. Requires the node to have zero active instances. Creates a backup snapshot before deletion.',
  })
  async unboardNode(@Param('id') id: string, @Body() dto: UnboardNodeDto) {
    try {
      const result = await this.nodes.unboard(id, dto.notes);
      if (!result) throw new AppError('NOT_FOUND', 'Node not found', 404);
      return result;
    } catch (err) {
      if (err instanceof AppError) throw err;
      throw new AppError(
        'CONFLICT',
        err instanceof Error ? err.message : 'Failed to unboard node',
        409,
      );
    }
  }

  @Post('nodes/:id/toggle-private')
  @Audit({ action: 'node.toggle_private', resource: 'Node' })
  @ApiOperation({
    summary:
      'Toggle a node as private/test cluster. Private nodes are excluded from automatic customer provisioning and are only eligible for users on their allowlist — a private node with an EMPTY allowlist can never be scheduled onto. Provisioning has no manual-assign path, so the allowlist (or making the node public) is the only way instances land on it.',
  })
  async togglePrivateNode(@Param('id') id: string, @Body() dto: TogglePrivateNodeDto) {
    const node = await NodeModel.findOne({ _id: id });
    if (!node) throw new AppError('NOT_FOUND', 'Node not found', 404);
    const nextIsPrivate = !node.isPrivate;
    await NodeModel.updateOne(
      { _id: id },
      { $set: { isPrivate: nextIsPrivate, updatedAt: new Date() } },
    );
    this.logger.warn(
      `Node ${node.name} (${id}) set to ${nextIsPrivate ? 'private' : 'public'}${dto.notes ? `: ${dto.notes}` : ''}`,
    );
    return { id, name: node.name, isPrivate: nextIsPrivate };
  }

  @Post('nodes/:id/private-allowlist')
  @Audit({ action: 'node.set_private_allowlist', resource: 'Node' })
  @ApiOperation({
    summary:
      'Set which user emails may be auto-scheduled onto a private node. Public nodes ignore this list.',
  })
  async setPrivateAllowlist(@Param('id') id: string, @Body() dto: SetPrivateAllowlistDto) {
    const node = await NodeModel.findOne({ _id: id });
    if (!node) throw new AppError('NOT_FOUND', 'Node not found', 404);

    const emails = [
      ...new Set((dto.emails ?? []).map((e) => e.trim().toLowerCase()).filter(Boolean)),
    ];
    const users = emails.length
      ? ((await UserModel.find({ email: { $in: emails } })
          .select({ email: 1 })
          .lean()) as any[])
      : [];
    const foundByEmail = new Map(users.map((u) => [String(u.email).toLowerCase(), String(u._id)]));
    const missing = emails.filter((e) => !foundByEmail.has(e));
    if (missing.length) {
      throw new AppError(
        'USER_NOT_FOUND',
        `No account for: ${missing.join(', ')}. Those users must sign up first.`,
        404,
      );
    }
    const privateAllowUserIds = emails.map((e) => foundByEmail.get(e)!);
    await NodeModel.updateOne(
      { _id: id },
      { $set: { privateAllowUserIds, isPrivate: true, updatedAt: new Date() } },
    );
    this.logger.warn(
      `Node ${node.name} (${id}) private allowlist → ${emails.join(', ') || '(empty)'}${dto.notes ? `: ${dto.notes}` : ''}`,
    );
    return {
      id,
      name: node.name,
      isPrivate: true,
      emails,
      privateAllowUserIds,
    };
  }

  @Patch('nodes/:id/purpose')
  @Audit({ action: 'node.set_purpose', resource: 'Node' })
  @ApiOperation({
    summary:
      'Set the administrative purpose of a node (public/partner/private/dedicated). Partner, private and dedicated nodes become private so only allowlisted users can be scheduled onto them.',
  })
  async setNodePurpose(@Param('id') id: string, @Body() dto: SetNodePurposeDto) {
    const node = await NodeModel.findOne({ _id: id });
    if (!node) throw new AppError('NOT_FOUND', 'Node not found', 404);

    const isPrivate = dto.purpose !== 'public';
    const wasDedicated = node.purpose === 'dedicated';
    const willBeDedicated = dto.purpose === 'dedicated';
    await NodeModel.updateOne(
      { _id: id },
      { $set: { purpose: dto.purpose, isPrivate, updatedAt: new Date() } },
    );
    this.logger.warn(
      `Node ${node.name} (${id}) purpose set to ${dto.purpose}${dto.notes ? `: ${dto.notes}` : ''}`,
    );

    // The agent reads NAIRACLOUD_DEDICATED once at startup, so flipping a node
    // between dedicated and shared must re-write its agent.env and restart the
    // agent for the change to take effect. Reuse the idempotent onboarding job
    // to re-sync the host config; a failed re-sync never rolls back the change.
    let agentResync: 'queued' | 'skipped' | 'failed' = 'skipped';
    if (wasDedicated !== willBeDedicated) {
      try {
        await this.nodeOnboarding.retryOnboard(id);
        agentResync = 'queued';
      } catch (err) {
        agentResync = 'failed';
        this.logger.warn(
          `Node ${node.name} (${id}) purpose changed but agent re-sync failed: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
    }

    return { id, name: node.name, purpose: dto.purpose, isPrivate, agentResync };
  }

  @Patch('nodes/:id/containerization')
  @Audit({ action: 'node.set_containerization', resource: 'Node' })
  @ApiOperation({
    summary:
      'Set whether this node is a Docker/DinD pool (true) or no-Docker pool (false). Docker and no-Docker clusters never share a node. Re-syncs the agent when the flag changes.',
  })
  async setNodeContainerization(@Param('id') id: string, @Body() dto: SetNodeContainerizationDto) {
    const node = await NodeModel.findOne({ _id: id });
    if (!node) throw new AppError('NOT_FOUND', 'Node not found', 404);

    const runtime = ((node as { runtime?: string }).runtime || 'docker').toLowerCase();
    if (runtime === 'incus' && dto.allowsContainerization) {
      throw new AppError('VALIDATION_ERROR', 'Incus nodes cannot join the Docker/DinD pool', 400);
    }

    const prev =
      typeof (node as { allowsContainerization?: boolean }).allowsContainerization === 'boolean'
        ? (node as { allowsContainerization?: boolean }).allowsContainerization === true
        : node.purpose === 'dedicated';
    const next = dto.allowsContainerization === true;

    await NodeModel.updateOne(
      { _id: id },
      { $set: { allowsContainerization: next, updatedAt: new Date() } },
    );
    this.logger.warn(
      `Node ${node.name} (${id}) allowsContainerization → ${next}${dto.notes ? `: ${dto.notes}` : ''}`,
    );

    let agentResync: 'queued' | 'skipped' | 'failed' = 'skipped';
    if (prev !== next) {
      try {
        await this.nodeOnboarding.retryOnboard(id);
        agentResync = 'queued';
      } catch (err) {
        agentResync = 'failed';
        this.logger.warn(
          `Node ${node.name} (${id}) containerization changed but agent re-sync failed: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
    }

    return {
      id,
      name: node.name,
      allowsContainerization: next,
      agentResync,
    };
  }

  @Get('instances')
  async adminInstances(@Query() q: PaginationQueryDto) {
    const [total, rows] = await Promise.all([
      InstanceModel.countDocuments({ deletedAt: null }),
      (await InstanceModel.find({ deletedAt: null })
        .sort({ createdAt: -1 })
        .skip((q.page - 1) * q.limit)
        .limit(q.limit)
        .lean()) as any[],
    ]);
    const items = await Promise.all(
      rows.map(async (i: any) => {
        const [plan, user, node] = await Promise.all([
          (await PlanModel.findOne({ _id: i.planId }).lean()) as any,
          (await UserModel.findOne({ _id: i.userId }).select({ email: 1 }).lean()) as any,
          (await NodeModel.findOne({ _id: i.nodeId }).lean()) as any,
        ]);
        const routes = publicizeRoutes(
          normalizeRoutes(i.routes, {
            webOriginPort: i.webOriginPort,
            customDomains: i.customDomains,
          }),
          i.hostname,
          node?.ip,
        );
        const web = routes.find((r) => r.label === 'web') ?? routes[0];
        return {
          ...i,
          id: String(i._id),
          routes,
          webOriginPort: web?.originPort ?? 80,
          websiteUrl: web?.url || platformWebsiteUrl(i.hostname, node?.ip),
          plan: plan ? { ...plan, id: String(plan._id) } : null,
          user: user ? { email: user.email } : null,
          node: node ? { ...node, id: String(node._id) } : null,
        };
      }),
    );
    return { items, meta: { page: q.page, limit: q.limit, total } };
  }

  @Get('orders')
  @ApiOperation({
    summary:
      'Placed orders in lifecycle order (newest first). stage: PENDING (awaiting capacity), PROVISIONING, LIVE, SUSPENDED, ERROR.',
  })
  async adminOrders(@Query() q: PaginationQueryDto, @Query('stage') stage?: string) {
    const where: Record<string, unknown> = {
      deletedAt: null,
      status: { $ne: InstanceStatus.DELETED },
    };
    if (stage) {
      const stages: Record<string, any> = {
        PENDING: { $in: [InstanceStatus.CREATING, InstanceStatus.WAITLISTED] },
        PROVISIONING: {
          $in: [
            InstanceStatus.BOOTING,
            InstanceStatus.REBUILDING,
            InstanceStatus.RESTARTING,
            InstanceStatus.STOPPING,
          ],
        },
        LIVE: { $in: [InstanceStatus.RUNNING, InstanceStatus.STOPPED, InstanceStatus.DEGRADED] },
        SUSPENDED: InstanceStatus.SUSPENDED,
        ERROR: InstanceStatus.ERROR,
      };
      where.status = stages[stage.toUpperCase()] ?? where.status;
    }
    const [pendingCount, total, rows] = await Promise.all([
      InstanceModel.countDocuments({
        deletedAt: null,
        status: { $in: [InstanceStatus.CREATING, InstanceStatus.WAITLISTED] },
      }),
      InstanceModel.countDocuments(where),
      (await InstanceModel.find(where)
        .sort({ createdAt: -1 })
        .skip((q.page - 1) * q.limit)
        .limit(q.limit)
        .lean()) as any[],
    ]);
    const items = await Promise.all(
      rows.map(async (i: any) => {
        const [plan, user, node] = await Promise.all([
          (await PlanModel.findOne({ _id: i.planId }).lean()) as any,
          (await UserModel.findOne({ _id: i.userId }).select({ email: 1, name: 1 }).lean()) as any,
          i.nodeId
            ? ((await NodeModel.findOne({ _id: i.nodeId })
                .select({ name: 1, provider: 1, region: 1 })
                .lean()) as any)
            : null,
        ]);
        const out = { ...i };
        delete out.rootPasswordEnc;
        return {
          ...out,
          id: String(i._id),
          stage: orderStage(i.status),
          plan: plan
            ? {
                id: String(plan._id),
                name: plan.name,
                cpu: plan.cpu,
                ramMb: plan.ramMb,
                storageGb: plan.storageGb,
                priceNgn: plan.priceNgn,
                dedicated: Boolean(plan.dedicated),
                allocationMode: planAllocationMode(plan),
              }
            : null,
          user: user ? { id: String(user._id), email: user.email, name: user.name } : null,
          node: node ? { ...node, id: String(node._id) } : null,
        };
      }),
    );
    return { items, pending: pendingCount, meta: { page: q.page, limit: q.limit, total } };
  }

  @Get('instances/:id')
  adminInstance(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.instances.get(user.id, id, 'ADMIN');
  }

  @Post('instances/:id/suspend')
  @Audit({ action: 'instance.suspend', resource: 'Instance' })
  async suspend(@Param('id') id: string) {
    await InstanceModel.updateOne({ _id: id }, { $set: { status: 'SUSPENDED' } });
    return { message: 'Instance suspended' };
  }

  @Post('instances/:id/quarantine')
  @Audit({ action: 'instance.quarantine', resource: 'Instance' })
  @ApiOperation({
    summary:
      'Quarantine an instance: stop its container, suspend it, and notify the owner with the reason.',
  })
  async quarantine(@Param('id') id: string, @Body() dto: QuarantineInstanceDto) {
    const days = dto.durationDays ?? 2;
    const appealDeadline = days > 0 ? new Date(Date.now() + days * 86400_000) : null;
    return this.instances.quarantine(id, { reason: dto.reason, source: 'admin', appealDeadline });
  }

  @Post('instances/:id/unquarantine')
  @Audit({ action: 'instance.unquarantine', resource: 'Instance' })
  @ApiOperation({
    summary: 'Lift a quarantine: clear the block and return the instance to STOPPED.',
  })
  unquarantine(@Param('id') id: string) {
    return this.instances.unquarantine(id);
  }

  @Post('instances/:id/resume')
  @Audit({ action: 'instance.resume', resource: 'Instance' })
  async resume(@Param('id') id: string) {
    await InstanceModel.updateOne({ _id: id }, { $set: { status: 'STOPPED' } });
    return { message: 'Instance resumed (stopped). Customer can start it.' };
  }

  @Post('instances/:id/provision')
  @Audit({ action: 'instance.provision', resource: 'Instance' })
  @ApiOperation({
    summary:
      'Trigger provisioning for a pending/waitlisted instance. Pass nodeId to pair a manual-allocation order to a specific cluster.',
  })
  async provisionInstance(@Param('id') id: string, @Body() dto?: AllocateInstanceDto) {
    await this.provisioning.provision(id, dto?.nodeId ? { nodeId: dto.nodeId } : undefined);
    return { message: dto?.nodeId ? 'Allocated to node — provisioning started' : 'Provisioning triggered' };
  }

  @Post('instances/:id/allocate')
  @Audit({ action: 'instance.allocate', resource: 'Instance' })
  @ApiOperation({
    summary:
      'Pair a waitlisted (usually dedicated/manual) order to a cluster and start provisioning on that node.',
  })
  async allocateInstance(@Param('id') id: string, @Body() dto: AllocateInstanceDto) {
    await this.provisioning.provision(id, { nodeId: dto.nodeId });
    return { message: 'Allocated to node — provisioning started', nodeId: dto.nodeId };
  }

  @Delete('instances/:id')
  @Audit({ action: 'instance.delete', resource: 'Instance' })
  @ApiOperation({
    summary:
      'Destroy an instance: queues container, volume and route teardown on the owning node. Irreversible.',
  })
  destroyInstance(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.instances.remove(user.id, id, 'ADMIN');
  }

  @Post('instances/:id/move')
  @Audit({ action: 'instance.move', resource: 'Instance' })
  async move(@Param('id') id: string, @Body() dto: MoveDto) {
    const instance = (await InstanceModel.findOne({ _id: id }).lean()) as any;
    if (!instance) throw new AppError('NOT_FOUND', 'Instance not found', 404);
    const [plan, node] = await Promise.all([
      (await PlanModel.findOne({ _id: instance.planId }).lean()) as any,
      (await NodeModel.findOne({ _id: instance.nodeId }).lean()) as any,
    ]);
    if (!node) return { message: 'Instance has no node' };
    if (!plan) throw new AppError('NOT_FOUND', 'Plan not found', 404);
    await this.scheduler.releaseCapacity(String(node._id), {
      cpu: plan.cpu,
      ramMb: plan.ramMb,
      storageGb: plan.storageGb,
    });
    const ok = await this.scheduler.reserveCapacity(dto.targetNodeId, {
      cpu: plan.cpu,
      ramMb: plan.ramMb,
      storageGb: plan.storageGb,
    });
    if (!ok) {
      await this.scheduler.reserveCapacity(String(node._id), {
        cpu: plan.cpu,
        ramMb: plan.ramMb,
        storageGb: plan.storageGb,
      });
      return { message: 'Target node has no capacity' };
    }
    await InstanceModel.updateOne({ _id: id }, { $set: { nodeId: dto.targetNodeId } });
    return {
      message: 'Instance reassigned (live migrate is post-MVP)',
      targetNodeId: dto.targetNodeId,
    };
  }

  @Get('instances/:id/logs')
  async instanceLogs(@Param('id') id: string) {
    const rows = (await AuditLogModel.find({ resource: 'Instance' })
      .sort({ timestamp: -1 })
      .limit(500)
      .lean()) as any[];
    return rows
      .filter((row) => {
        const meta = row.metadata as { params?: { id?: string } } | null;
        return meta?.params?.id === id;
      })
      .slice(0, 100)
      .map((row) => ({ ...row, id: String(row._id) }));
  }

  @Get('customers')
  async customers(@Query() q: PaginationQueryDto) {
    const [total, rows] = await Promise.all([
      UserModel.countDocuments({ role: 'CUSTOMER' }),
      (await UserModel.find({ role: 'CUSTOMER' })
        .sort({ createdAt: -1 })
        .skip((q.page - 1) * q.limit)
        .limit(q.limit)
        .select({ id: true, email: true, name: true, status: true, createdAt: true })
        .lean()) as any[],
    ]);
    const counts = await InstanceModel.aggregate<{ _id: string; count: number }>([
      { $match: { userId: { $in: rows.map((r) => String(r._id)) } } },
      { $group: { _id: '$userId', count: { $sum: 1 } } },
    ]);
    const countMap = new Map(counts.map((c) => [c._id, c.count]));
    const items = rows.map((r) => ({
      id: String(r._id),
      email: r.email,
      name: r.name,
      status: r.status,
      createdAt: r.createdAt,
      _count: { instances: countMap.get(String(r._id)) ?? 0 },
    }));
    return { items, meta: { page: q.page, limit: q.limit, total } };
  }

  @Get('customers/:id')
  async customer(@Param('id') id: string) {
    const user = (await UserModel.findOne({ _id: id }).lean()) as any;
    if (!user) return null;
    const [instances, subscriptions, payments] = await Promise.all([
      (await InstanceModel.find({ userId: id }).sort({ createdAt: -1 }).lean()) as any[],
      (await SubscriptionModel.find({ userId: id }).sort({ createdAt: -1 }).lean()) as any[],
      (await PaymentModel.find({ userId: id }).sort({ createdAt: -1 }).limit(20).lean()) as any[],
    ]);
    return {
      ...user,
      _id: String(user._id),
      instances: instances.map((i) => ({ ...i, id: String(i._id) })),
      subscriptions: subscriptions.map((s) => ({ ...s, id: String(s._id) })),
      payments: payments.map((p) => ({ ...p, id: String(p._id) })),
    };
  }

  @Post('customers/:id/suspend')
  @Audit({ action: 'customer.suspend', resource: 'User' })
  async suspendCustomer(@Param('id') id: string) {
    await UserModel.updateOne({ _id: id }, { $set: { status: UserStatus.SUSPENDED } });
    return { message: 'Customer suspended' };
  }

  @Post('customers/:id/terminate')
  @Audit({ action: 'customer.terminate', resource: 'User' })
  @ApiOperation({
    summary:
      'Terminate an account for AUP violation. Instances are stopped now and data is removed after 14 days.',
  })
  async terminateCustomer(@Param('id') id: string) {
    const user = await UserModel.findOne({ _id: id });
    if (!user) throw new AppError('NOT_FOUND', 'Customer not found', 404);
    const instances = await InstanceModel.find({
      userId: id,
      deletedAt: null,
      status: { $ne: InstanceStatus.DELETED },
    });
    for (const instance of instances) {
      await InstanceModel.updateOne(
        { _id: instance.id },
        { $set: { status: InstanceStatus.SUSPENDED } },
      );
    }
    await UserModel.updateOne(
      { _id: id },
      { $set: { status: UserStatus.TERMINATED, terminatedAt: new Date() } },
    );
    const hostname = instances[0]?.hostname ?? null;
    await this.notifications.abuseSuspended(id, hostname);
    return {
      message: 'Account terminated; instances stopped and scheduled for deletion in 14 days',
    };
  }

  @Get('plans')
  @ApiOperation({ summary: 'List all catalog plans including DISABLED' })
  listPlans() {
    return this.plans.adminList();
  }

  @Post('plans')
  @Audit({ action: 'plan.create', resource: 'Plan' })
  @ApiOperation({ summary: 'Create a catalog plan shown on customer deploy and pricing' })
  createPlan(@Body() dto: PlanCreateDto) {
    return this.plans.adminCreate(dto);
  }

  @Patch('plans/:id')
  @Audit({ action: 'plan.update', resource: 'Plan' })
  patchPlan(@Param('id') id: string, @Body() dto: PlanPatchDto) {
    return this.plans.adminUpdate(id, dto);
  }

  //   @Get('apps')
  //   @ApiOperation({ summary: 'List marketplace apps including DRAFT and DISABLED' })
  //   listApps() {
  //     return this.clusters.adminListApps();
  //   }
  //
  //   @Get('apps/:id')
  //   @ApiOperation({ summary: 'Get marketplace app by id or slug (any status)' })
  //   getApp(@Param('id') id: string) {
  //     return this.clusters.adminGetApp(id);
  //   }
  //
  //   @Post('apps')
  //   @Audit({ action: 'app.create', resource: 'App' })
  //   @ApiOperation({ summary: 'Create a marketplace app (defaults to DRAFT for testing)' })
  //   createApp(@Body() dto: AppCreateDto) {
  //     return this.clusters.adminCreateApp(dto);
  //   }
  //
  //   @Patch('apps/:id')
  //   @Audit({ action: 'app.update', resource: 'App' })
  //   @ApiOperation({ summary: 'Update marketplace app; set status ACTIVE to publish' })
  //   patchApp(@Param('id') id: string, @Body() dto: AppPatchDto) {
  //     return this.clusters.adminUpdateApp(id, dto);
  //   }
  //
  //   @Delete('apps/:id')
  //   @Audit({ action: 'app.delete', resource: 'App' })
  //   @ApiOperation({ summary: 'Delete marketplace app when no clusters reference it' })
  //   deleteApp(@Param('id') id: string) {
  //     return this.clusters.adminDeleteApp(id);
  //   }
  //
  //   @Post('apps/:id/test-deploy')
  //   @Audit({ action: 'app.test_deploy', resource: 'App' })
  //   @ApiOperation({
  //     summary: 'Provision a cluster for this app as the admin user (works for DRAFT apps)',
  //   })
  //   testDeployApp(
  //     @CurrentUser() user: AuthenticatedUser,
  //     @Param('id') id: string,
  //     @Body() body: { planId: string; env?: Record<string, string>; managedServices?: string[] },
  //   ) {
  //     if (!body?.planId) throw new AppError('VALIDATION', 'planId is required', 400);
  //     return this.clusters.createCluster(
  //       user.id,
  //       { appId: id, planId: body.planId, env: body.env, managedServices: body.managedServices },
  //       { role: 'ADMIN' },
  //     );
  //   }

  @Get('payments')
  payments(@Query() q: PaginationQueryDto) {
    return this.billing.listPayments(q.page, q.limit);
  }

  @Post('payments/:reference/retry-verification')
  @Audit({ action: 'payment.retry_verify', resource: 'Payment' })
  retryPay(@Param('reference') reference: string) {
    return this.billing.retryVerification(reference);
  }

  @Get('subscriptions')
  async subscriptions(@Query() q: PaginationQueryDto) {
    const rows = (await SubscriptionModel.find()
      .sort({ createdAt: -1 })
      .skip((q.page - 1) * q.limit)
      .limit(q.limit)
      .lean()) as any[];
    const [users, plans, instances] = await Promise.all([
      (await UserModel.find({ _id: { $in: [...new Set(rows.map((s) => s.userId))] } })
        .select({ email: 1 })
        .lean()) as any[],
      (await PlanModel.find({
        _id: { $in: [...new Set(rows.map((s) => s.planId))] },
      }).lean()) as any[],
      (await InstanceModel.find({
        _id: { $in: [...new Set(rows.map((s) => s.instanceId))] },
      }).lean()) as any[],
    ]);
    const userMap = new Map(users.map((u) => [String(u._id), u]));
    const planMap = new Map(plans.map((p) => [String(p._id), p]));
    const instanceMap = new Map(instances.map((i) => [String(i._id), i]));
    return rows.map((s) => ({
      ...s,
      id: String(s._id),
      user: userMap.get(s.userId) ? { email: userMap.get(s.userId)!.email } : null,
      plan: planMap.get(s.planId)
        ? { ...planMap.get(s.planId)!, id: String(planMap.get(s.planId)!._id) }
        : null,
      instance: instanceMap.get(s.instanceId)
        ? { ...instanceMap.get(s.instanceId)!, id: String(instanceMap.get(s.instanceId)!._id) }
        : null,
    }));
  }

  @Get('usage/aggregate')
  async usageAgg() {
    const count = await UsageMetricModel.countDocuments();
    return { samples: count };
  }

  @Get('incidents')
  incidents() {
    return this.status.incidents();
  }

  @Post('incidents')
  @Audit({ action: 'incident.create', resource: 'Incident' })
  createIncident(@Body() dto: IncidentDto) {
    return this.status.createIncident(dto);
  }

  @Patch('incidents/:id')
  @Audit({ action: 'incident.update', resource: 'Incident' })
  patchIncident(@Param('id') id: string, @Body() dto: Partial<IncidentDto>) {
    return this.status.patchIncident(id, dto);
  }

  @Get('abuse-queue')
  abuseQueue(@Query() q: PaginationQueryDto) {
    return this.abuse.list(q.page, q.limit);
  }

  @Post('abuse-queue/:id/resolve')
  @Audit({ action: 'abuse.resolve', resource: 'AbuseCase' })
  resolveAbuse(
    @Param('id') id: string,
    @Body() dto: AbuseResolveDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.abuse.resolve(id, user.id, dto.status ?? 'RESOLVED', dto.action ?? 'none');
  }

  @Get('security-events')
  @ApiOperation({ summary: 'Security events: container quarantines + egress breaches' })
  securityEvents(
    @Query()
    q: PaginationQueryDto & {
      status?: string;
      kind?: string;
      nodeId?: string;
      instanceId?: string;
    },
  ) {
    return this.nodes.listSecurityEvents({
      page: q.page,
      limit: q.limit,
      status: q.status,
      kind: q.kind,
      nodeId: q.nodeId,
      instanceId: q.instanceId,
    });
  }

  @Post('security-events/:id/resolve')
  @Audit({ action: 'security.resolve', resource: 'SecurityEvent' })
  resolveSecurityEvent(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.nodes.resolveSecurityEvent(id, user.id);
  }

  @Get('audit-logs')
  auditLogs(@Query() q: PaginationQueryDto & { userId?: string; resource?: string }) {
    return this.audit.list(q.page, q.limit, { userId: q.userId, resource: q.resource });
  }

  @Get('settings')
  getSettings() {
    return this.settings.all();
  }

  @Patch('settings')
  @Audit({ action: 'settings.update', resource: 'SystemSetting' })
  patchSettings(@Body() body: Record<string, unknown>) {
    return this.settings.patch(body);
  }

  // ---------- Partner program management ----------

  @Get('partners/:id/instances')
  @ApiOperation({ summary: 'List all instances provisioned by a partner program.' })
  async partnerInstances(@Param('id') id: string, @Query() q: PaginationQueryDto) {
    const [total, rows] = await Promise.all([
      InstanceModel.countDocuments({ partnerId: id, deletedAt: null }),
      (await InstanceModel.find({ partnerId: id, deletedAt: null })
        .sort({ createdAt: -1 })
        .skip((q.page - 1) * q.limit)
        .limit(q.limit)
        .lean()) as any[],
    ]);
    const items = await Promise.all(
      rows.map(async (i: any) => {
        const [plan, user] = await Promise.all([
          (await PlanModel.findOne({ _id: i.planId }).lean()) as any,
          (await UserModel.findOne({ _id: i.userId }).select({ email: 1 }).lean()) as any,
        ]);
        return {
          ...i,
          id: String(i._id),
          plan: plan
            ? { ...plan, id: String(plan._id), name: plan.name, priceNgn: plan.priceNgn }
            : null,
          user: user ? { id: String(user._id), email: user.email } : null,
        };
      }),
    );
    return { items, meta: { page: q.page, limit: q.limit, total } };
  }

  @Get('partners/:id/usage')
  @ApiOperation({
    summary:
      'Aggregate usage for all instances in a partner program (avg CPU/RAM/disk/net + billed total).',
  })
  async partnerUsage(@Param('id') id: string, @Query('months') months = 1) {
    const m = Number(months);
    if (m < 1 || m > 12) {
      throw new AppError('VALIDATION_ERROR', 'Months must be between 1 and 12', 400);
    }
    return this.billing.partnerUsage(id, m);
  }

  @Get('partners/:id/invoices')
  @ApiOperation({ summary: 'List invoices billed to a partner program.' })
  async partnerInvoices(@Param('id') id: string, @Query() q: PaginationQueryDto) {
    return this.billing.listPartnerInvoices(id, q.page, q.limit);
  }

  @Post('partners/:id/invoice')
  @Audit({ action: 'partner.invoice_create', resource: 'Invoice' })
  @ApiOperation({
    summary: 'Create a new invoice for a partner program covering all its instances.',
  })
  async partnerCreateInvoice(@Param('id') id: string) {
    return this.billing.createPartnerInvoice(id);
  }

  @Get('partners/:id/logs')
  @ApiOperation({ summary: 'List build/deploy logs for a partner program (admin view).' })
  async partnerLogs(@Param('id') id: string, @Query() q: PaginationQueryDto) {
    const items = await this.logs.listLogs(id, Number(q.page), Number(q.limit));
    return items;
  }

  @Post('cs-agent-keys')
  @Audit({ action: 'cs_agent_key.create', resource: 'ServiceAgentKey' })
  @ApiOperation({
    summary: 'Create a CS-agent (n8n) service key. Raw nc_agent_ secret is returned once.',
  })
  createCsAgentKey(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateCsAgentKeyDto) {
    return this.csAgentKeys.create(dto.name, user.id);
  }

  @Get('cs-agent-keys')
  @ApiOperation({ summary: 'List active CS-agent service keys' })
  listCsAgentKeys() {
    return this.csAgentKeys.list();
  }

  @Delete('cs-agent-keys/:id')
  @Audit({ action: 'cs_agent_key.revoke', resource: 'ServiceAgentKey' })
  @ApiOperation({ summary: 'Revoke a CS-agent service key' })
  revokeCsAgentKey(@Param('id') id: string) {
    return this.csAgentKeys.revoke(id);
  }
}

const PENDING_ORDER_STATUSES: InstanceStatus[] = [
  InstanceStatus.CREATING,
  InstanceStatus.WAITLISTED,
];
const PROVISIONING_ORDER_STATUSES: InstanceStatus[] = [
  InstanceStatus.BOOTING,
  InstanceStatus.REBUILDING,
  InstanceStatus.RESTARTING,
  InstanceStatus.STOPPING,
];
const LIVE_ORDER_STATUSES: InstanceStatus[] = [
  InstanceStatus.RUNNING,
  InstanceStatus.STOPPED,
  InstanceStatus.DEGRADED,
];

function orderStage(status: string): 'PENDING' | 'PROVISIONING' | 'LIVE' | 'SUSPENDED' | 'ERROR' {
  if (PENDING_ORDER_STATUSES.includes(status as InstanceStatus)) return 'PENDING';
  if (PROVISIONING_ORDER_STATUSES.includes(status as InstanceStatus)) return 'PROVISIONING';
  if (LIVE_ORDER_STATUSES.includes(status as InstanceStatus)) return 'LIVE';
  if (status === InstanceStatus.SUSPENDED) return 'SUSPENDED';
  return 'ERROR';
}
