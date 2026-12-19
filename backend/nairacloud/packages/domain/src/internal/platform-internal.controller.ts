import type { Request } from 'express';
import { rawResponse } from '@nairacloud/common';
import { workspaceUploadStorage, putWorkspaceUpload } from '../guest-cluster-storage';
import { ObjectStoreError } from '../cluster-object-store';
import { platformInstanceScopeFilter } from '../instances/instances.service';
import { createHash, randomBytes } from 'node:crypto';
import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  Post,
  Req,
  StreamableFile,
  Query,
  ServiceUnavailableException,
  UseGuards,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Type } from 'class-transformer';
import { ApiExcludeController } from '@nestjs/swagger';
import { IsIn, IsInt, IsOptional, IsString, Max, Min, MinLength } from 'class-validator';
import { Public, SkipCsrf } from '@nairacloud/common';
import {
  isNodePlaceable,
  NodeModel,
  OrganizationModel,
  PlanModel,
  UserModel,
} from '@nairacloud/mongoose';
import { CreateInstanceDto } from '../instances/dto/instance.dto';
import { InstancesService } from '../instances/instances.service';
import { UsageService } from '../usage/usage.service';
import { PlatformServiceHmacGuard } from './platform-service-hmac.guard';
import { PlatformCommandService } from './platform-command.service';
import { PlatformPartnerService } from './platform-partner.service';
import { ReleaseDeploymentsService, type SubmitReleaseInput } from '../builds/release-deployments.service';
import { LogsService } from '../logs/logs.service';

export function platformOrganizationIdForWorkspace(workspaceId: string): string {
  return `dplg_${createHash('sha256').update(workspaceId).digest('hex').slice(0, 40)}`;
}

export function platformPrincipalUserIdForWorkspace(workspaceId: string, baseUserId: string): string {
  const digest = createHash('sha256').update(workspaceId).digest('hex').slice(0, 24);
  return `${baseUserId}-${digest}`;
}

export function platformPrincipalEmailForWorkspace(workspaceId: string, baseEmail: string): string {
  const digest = createHash('sha256').update(workspaceId).digest('hex').slice(0, 16);
  const [local, domain] = baseEmail.split('@');
  return `${local}+${digest}@${domain}`;
}

class PlatformActionDto {
  @IsString()
  @IsIn(['start', 'stop', 'restart'])
  action!: 'start' | 'stop' | 'restart';
}

class PlatformPaginationDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10_000)
  page = 1;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit = 20;
}

@ApiExcludeController()
@Public()
@SkipCsrf()
@UseGuards(PlatformServiceHmacGuard)
@Controller('internal/v1/platform')
export class PlatformInternalController {
  constructor(
    private readonly config: ConfigService,
    private readonly instances: InstancesService,
    private readonly usage: UsageService,
    private readonly releases: ReleaseDeploymentsService,
    private readonly commands: PlatformCommandService,
    private readonly platformPartner: PlatformPartnerService,
    private readonly logs: LogsService,
  ) {}

  @Post('workspaces/:workspaceId/organizations/:organizationId/instances/:id/exec')
  async exec(
    @Param('workspaceId') workspaceId: string,
    @Param('organizationId') organizationId: string,
    @Param('id') id: string,
    @Body('command') command: string,
  ) {
    const context = await this.context(workspaceId, organizationId);
    return this.commands.start(context.userId, context.scope, id, command);
  }

  @Get('workspaces/:workspaceId/organizations/:organizationId/exec/:sessionId/logs')
  async execLogs(
    @Param('workspaceId') workspaceId: string,
    @Param('organizationId') organizationId: string,
    @Param('sessionId') sessionId: string,
    @Query('after') after = '0',
  ) {
    const context = await this.context(workspaceId, organizationId);
    return this.commands.logs(context.scope, sessionId, Math.max(0, Number(after) || 0));
  }

  @Post('workspaces/:workspaceId/organizations/:organizationId/exec/:sessionId/input')
  @HttpCode(204)
  async execInput(
    @Param('workspaceId') workspaceId: string,
    @Param('organizationId') organizationId: string,
    @Param('sessionId') sessionId: string,
    @Body('input') input: unknown,
  ) {
    const context = await this.context(workspaceId, organizationId);
    this.commands.input(context.scope, sessionId, input);
  }

  @Delete('workspaces/:workspaceId/organizations/:organizationId/exec/:sessionId')
  @HttpCode(204)
  async killExec(
    @Param('workspaceId') workspaceId: string,
    @Param('organizationId') organizationId: string,
    @Param('sessionId') sessionId: string,
  ) {
    const context = await this.context(workspaceId, organizationId);
    this.commands.kill(context.scope, sessionId);
  }


  @Get('health')
  async health() {
    const nodes = await NodeModel.find({})
      .select({ status: 1, lastHeartbeatAt: 1 })
      .lean() as Array<{ status?: string; lastHeartbeatAt?: Date }>;
    const onlineNodes = nodes.filter((node) => isNodePlaceable(node)).length;
    return {
      ok: true,
      service: 'nairacloud-platform-control-plane',
      checkedAt: new Date().toISOString(),
      provisioningEnabled: this.config.get<boolean>('DEPLOGRAM_PLATFORM_PROVISIONING_ENABLED', false) === true,
      onlineNodes,
      computeAvailable: onlineNodes > 0,
    };
  }

  @Get('workspaces/:workspaceId/organizations/:organizationId/plans')
  async plans(
    @Param('workspaceId') workspaceId: string,
    @Param('organizationId') organizationId: string,
  ) {
    await this.context(workspaceId, organizationId);
    return PlanModel.find({ status: { $ne: 'DISABLED' } })
      .select('_id name slug description cpu ramMb storageGb priceNgn')
      .sort({ priceNgn: 1 })
      .lean();
  }

  @Get('workspaces/:workspaceId/organizations/:organizationId/instances')
  async list(
    @Param('workspaceId') workspaceId: string,
    @Param('organizationId') organizationId: string,
    @Query() query: PlatformPaginationDto,
  ) {
    const context = await this.context(workspaceId, organizationId);
    return this.instances.listForPlatform(
      context.userId,
      context.scope,
      Number(query.page) || 1,
      Number(query.limit) || 20,
    );
  }

  @Get('workspaces/:workspaceId/organizations/:organizationId/instances/:id')
  async get(
    @Param('workspaceId') workspaceId: string,
    @Param('organizationId') organizationId: string,
    @Param('id') id: string,
  ) {
    const context = await this.context(workspaceId, organizationId);
    return this.instances.getForPlatform(context.userId, context.scope, id);
  }

  @Post('workspaces/:workspaceId/organizations/:organizationId/instances')
  async create(
    @Param('workspaceId') workspaceId: string,
    @Param('organizationId') organizationId: string,
    @Body() dto: CreateInstanceDto,
  ) {
    const context = await this.context(workspaceId, organizationId);
    if (!this.config.get<boolean>('DEPLOGRAM_PLATFORM_PROVISIONING_ENABLED', false)) {
      throw new ServiceUnavailableException('New Deplogram compute provisioning is disabled until the billing rollout is approved.');
    }
    // Deplogram owns the customer-facing billing relationship. NairaCloud
    // bills the single platform partner principal and returns a one-time
    // password only to the authenticated Deplogram control plane.
    const password = dto.rootPassword || randomBytes(24).toString('base64url') + 'A1!';
    const result = await this.instances.createForPlatform(
      context.userId,
      context.partnerId,
      context.scope,
      { ...dto, rootPassword: password },
    );
    return {
      ...result,
      credentials: { username: 'root', password },
      billing: { principal: 'deplogram-platform', mode: 'partner-wholesale' },
    };
  }

  @Post('workspaces/:workspaceId/organizations/:organizationId/instances/:id/actions')
  async action(
    @Param('workspaceId') workspaceId: string,
    @Param('organizationId') organizationId: string,
    @Param('id') id: string,
    @Body() body: PlatformActionDto,
  ) {
    const context = await this.context(workspaceId, organizationId);
    const action = body.action === 'restart' ? 'REBOOT' : body.action.toUpperCase() as 'START' | 'STOP';
    return this.instances.actionForPlatform(context.userId, context.scope, id, action);
  }

  @Delete('workspaces/:workspaceId/organizations/:organizationId/instances/:id')
  @HttpCode(202)
  async remove(
    @Param('workspaceId') workspaceId: string,
    @Param('organizationId') organizationId: string,
    @Param('id') id: string,
  ) {
    const context = await this.context(workspaceId, organizationId);
    await this.instances.getForPlatform(context.userId, context.scope, id);
    if (await this.releases.hasStoredArtifacts(id)) {
      throw new ConflictException('This cluster has retained release artifacts.');
    }
    return this.instances.removeForPlatform(context.userId, context.scope, id);
  }

  @Get('workspaces/:workspaceId/organizations/:organizationId/telemetry/usage')
  async telemetryUsage(
    @Param('workspaceId') workspaceId: string,
    @Param('organizationId') organizationId: string,
  ) {
    const context = await this.context(workspaceId, organizationId);
    return this.usage.platformWorkspaceUsage(
      context.scope.workspaceId,
      context.scope.organizationId,
    );
  }

  @Get('workspaces/:workspaceId/organizations/:organizationId/telemetry/usage/series')
  async telemetryUsageSeries(
    @Param('workspaceId') workspaceId: string,
    @Param('organizationId') organizationId: string,
    @Query('range') range = '24h',
  ) {
    const context = await this.context(workspaceId, organizationId);
    if (!['realtime', '1h', '24h', '7d', '30d'].includes(range)) {
      throw new BadRequestException('Unsupported telemetry range.');
    }
    return this.usage.series(
      context.userId,
      range as 'realtime' | '1h' | '24h' | '7d' | '30d',
      context.scope.workspaceId,
    );
  }

  @Get('workspaces/:workspaceId/organizations/:organizationId/telemetry/egress')
  async telemetryEgress(
    @Param('workspaceId') workspaceId: string,
    @Param('organizationId') organizationId: string,
  ) {
    const context = await this.context(workspaceId, organizationId);
    return this.usage.workspaceEgress({ partnerId: context.partnerId, userId: context.userId });
  }

  @Get('workspaces/:workspaceId/organizations/:organizationId/usage')
  async reconcileUsage(
    @Param('workspaceId') workspaceId: string,
    @Param('organizationId') organizationId: string,
  ) {
    const context = await this.context(workspaceId, organizationId);
    return this.usage.platformWorkspaceUsage(
      context.scope.workspaceId,
      context.scope.organizationId,
    );
  }



  @Post('workspaces/:workspaceId/organizations/:organizationId/releases')
  async submitRelease(
    @Param('workspaceId') workspaceId: string,
    @Param('organizationId') organizationId: string,
    @Body() input: SubmitReleaseInput,
  ) {
    const context = await this.context(workspaceId, organizationId);
    return this.releases.submit(context.partnerId, input, context.userId);
  }

  @Get('workspaces/:workspaceId/organizations/:organizationId/releases/:id')
  async getRelease(
    @Param('workspaceId') workspaceId: string,
    @Param('organizationId') organizationId: string,
    @Param('id') id: string,
    @Query('includeLogs') includeLogs?: string,
    @Query('afterLogs') afterLogs?: string,
  ) {
    const context = await this.context(workspaceId, organizationId);
    const release = await this.releases.get(id, context.partnerId, context.userId);
    if (includeLogs !== 'true') return release;
    const streamId = await this.releases.getLogStreamId(id, context.partnerId);
    if (!streamId) return { ...release, logs: [] };
    const requestedAfter = afterLogs === undefined || afterLogs === '' ? -1 : Number(afterLogs);
    let cursor = Number.isFinite(requestedAfter) ? Math.floor(requestedAfter) : -1;
    const logs: Array<{
      n: number;
      at: string;
      step: 'clone' | 'install' | 'build' | 'deploy' | 'runtime';
      stream: 'stdout' | 'stderr';
      text: string;
    }> = [];
    for (let page = 0; page < 10; page += 1) {
      const result = await this.logs.listChunks(streamId, cursor, 1000);
      for (const chunk of result.chunks) {
        logs.push({
          n: chunk.chunkNumber,
          at: new Date(chunk.createdAt).toISOString(),
          step: chunk.step ?? 'build',
          stream: chunk.stream,
          text: chunk.content,
        });
      }
      if (result.chunks.length < 1000 || result.lastChunkNumber <= cursor) break;
      cursor = result.lastChunkNumber;
    }
    return { ...release, logs };
  }

  @Post('workspaces/:workspaceId/organizations/:organizationId/instances/:instanceId/storage/uploads/:key')
  async uploadClusterStorage(
    @Param('workspaceId') workspaceId: string,
    @Param('organizationId') organizationId: string,
    @Param('instanceId') instanceId: string,
    @Param('key') key: string,
    @Req() request: Request,
  ) {
    const store = await this.uploadStore(workspaceId, organizationId, instanceId, key);
    return putWorkspaceUpload(store, key, request.body);
  }

  @Get('workspaces/:workspaceId/organizations/:organizationId/instances/:instanceId/storage/uploads/:key')
  async downloadClusterStorage(
    @Param('workspaceId') workspaceId: string,
    @Param('organizationId') organizationId: string,
    @Param('instanceId') instanceId: string,
    @Param('key') key: string,
  ) {
    const store = await this.uploadStore(workspaceId, organizationId, instanceId, key);
    try {
      return rawResponse(new StreamableFile(await store.get(key)));
    } catch (error) {
      if (error instanceof ObjectStoreError && error.status === 404) {
        throw new NotFoundException('Upload not found.');
      }
      throw error;
    }
  }

  @Delete('workspaces/:workspaceId/organizations/:organizationId/instances/:instanceId/storage/uploads/:key')
  async deleteClusterStorage(
    @Param('workspaceId') workspaceId: string,
    @Param('organizationId') organizationId: string,
    @Param('instanceId') instanceId: string,
    @Param('key') key: string,
  ) {
    const store = await this.uploadStore(workspaceId, organizationId, instanceId, key);
    await store.delete(key);
    return { deleted: true };
  }

  private async uploadStore(workspaceId: string, organizationId: string, instanceId: string, key: string) {
    const context = await this.context(workspaceId, organizationId);
    return workspaceUploadStorage(platformInstanceScopeFilter(context.userId, context.scope), workspaceId, instanceId, key);
  }

  @Get('workspaces/:workspaceId/organizations/:organizationId/storage/artifacts')
  async getArtifactStorage(
    @Param('workspaceId') workspaceId: string,
    @Param('organizationId') organizationId: string,
  ) {
    const context = await this.context(workspaceId, organizationId);
    return { bytes: await this.releases.storedArtifactBytesForOwner(context.partnerId, context.userId) };
  }

  @Post('workspaces/:workspaceId/organizations/:organizationId/releases/:id/rollback')
  async rollbackRelease(
    @Param('workspaceId') workspaceId: string,
    @Param('organizationId') organizationId: string,
    @Param('id') id: string,
    @Body() body: { deploymentId: string },
  ) {
    const context = await this.context(workspaceId, organizationId);
    return this.releases.rollback(context.partnerId, id, body.deploymentId, context.userId);
  }

  @Post('workspaces/:workspaceId/organization')
  async ensureWorkspaceOrganization(@Param('workspaceId') workspaceId: string) {
    if (!workspaceId || workspaceId.length > 128) {
      throw new BadRequestException('Invalid platform workspace identity.');
    }
    const { userId } = await this.principal(workspaceId);
    const organizationId = platformOrganizationIdForWorkspace(workspaceId);
    try {
      await OrganizationModel.updateOne(
        { _id: organizationId },
        {
          $setOnInsert: {
            name: 'Deplogram Workspace',
            ownerId: userId,
          },
        },
        { upsert: true },
      );
    } catch (error) {
      // Two first requests may create the same deterministic organization.
      if ((error as { code?: number }).code !== 11000) throw error;
    }
    const organization = await OrganizationModel.findOne({ _id: organizationId })
      .select('ownerId')
      .lean() as { ownerId?: string } | null;
    if (!organization || organization.ownerId !== userId) {
      throw new ServiceUnavailableException('Workspace organization ownership could not be verified.');
    }
    return { workspaceId, organizationId };
  }

  private async context(workspaceId: string, organizationId: string) {
    const principal = await this.principal(workspaceId);
    if (!workspaceId || !organizationId || workspaceId.length > 128 || organizationId.length > 128) {
      throw new BadRequestException('Invalid platform workspace context.');
    }
    // Organization IDs are deterministic per Deplogram workspace. Checking
    // both the derived ID and service-principal owner prevents a valid HMAC
    // caller from accidentally (or deliberately) pairing one workspace with
    // another workspace's organization.
    const expectedOrganizationId = platformOrganizationIdForWorkspace(workspaceId);
    if (organizationId !== expectedOrganizationId) {
      throw new NotFoundException('Workspace organization mapping does not match this workspace.');
    }
    // Bootstrap the deterministic organization on first authenticated use.
    // This keeps Deplogram workspaces self-provisioning without requiring a
    // second customer-facing account-linking flow or a prior manual setup call.
    try {
      await OrganizationModel.updateOne(
        { _id: expectedOrganizationId },
        {
          $setOnInsert: {
            name: 'Deplogram Workspace',
            ownerId: principal.userId,
          },
        },
        { upsert: true },
      );
    } catch (error) {
      if ((error as { code?: number }).code !== 11000) throw error;
    }
    const organization = await OrganizationModel.findOne({
      _id: organizationId,
      ownerId: principal.userId,
    }).select('_id ownerId').lean();
    if (!organization) throw new NotFoundException('Mapped NairaCloud organization does not exist for this platform principal.');
    return {
      ...principal,
      scope: { workspaceId, organizationId, partnerId: principal.partnerId },
    };
  }

  private async principal(workspaceId: string) {
    const baseUserId = this.config.get<string>('DEPLOGRAM_PLATFORM_USER_ID');
    const partnerId = this.config.get<string>('DEPLOGRAM_PARTNER_PROGRAM_ID');
    const baseEmail = this.config.get<string>('DEPLOGRAM_PLATFORM_EMAIL');
    if (!baseUserId || !partnerId || !baseEmail || !workspaceId) {
      throw new ServiceUnavailableException('Deplogram platform billing principal is not configured.');
    }

    // Each workspace gets a distinct non-login service user so NairaCloud's
    // user/org quotas and ownership checks remain tenant-isolated. The single
    // partner program below remains the unified wholesale billing principal.
    const userId = platformPrincipalUserIdForWorkspace(workspaceId, baseUserId);
    const email = platformPrincipalEmailForWorkspace(workspaceId, baseEmail);
    try {
      await UserModel.updateOne(
        { _id: userId },
        { $setOnInsert: { email, name: 'Deplogram Workspace Principal', role: 'PARTNER' } },
        { upsert: true },
      );
    } catch (error) {
      // Concurrent first requests for one workspace can race on the same _id.
      if ((error as { code?: number }).code !== 11000) throw error;
    }
    const user = await UserModel.findOne({ _id: userId }).select('role').lean() as { role?: string } | null;
    if (user?.role !== 'PARTNER') {
      throw new ServiceUnavailableException('Configured Deplogram platform user is not a partner principal.');
    }

    const resolvedPartnerId = await this.platformPartner.ensureConfigured();
    if (!resolvedPartnerId) {
      throw new ServiceUnavailableException('Deplogram platform billing principal is unavailable or inactive.');
    }
    return { userId, partnerId: resolvedPartnerId };
  }
}
