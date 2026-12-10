import { Body, Controller, Delete, Get, Param, Post, Query, Res } from '@nestjs/common';
import { Response } from 'express';
import {
  ApiCookieAuth,
  ApiBearerAuth,
  ApiOperation,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import { IsString, IsOptional, IsInt, IsObject, IsBoolean, Matches, Max, MaxLength, Min, IsArray, ArrayMaxSize } from 'class-validator';
import {
  AppError,
  Audit,
  CurrentUser,
  type AuthenticatedUser,
  PaginationQueryDto,
} from '@nairacloud/common';
import { BuildsService } from './builds.service';
import { LogsService } from '../logs/logs.service';
import { ReleaseDeploymentsService } from './release-deployments.service';
import { PartnerProgramModel } from '@nairacloud/mongoose';

class TriggerBuildDto {
  @ApiProperty({ example: 'dep_abc123' })
  @IsString()
  deploymentId!: string;

  @ApiPropertyOptional({ example: 'main' })
  @IsOptional()
  @IsString()
  branch?: string;

  @ApiPropertyOptional({ example: 'sha-abc123' })
  @IsOptional()
  @IsString()
  ref?: string;

  @ApiPropertyOptional({ example: 'inst_xyz789' })
  @IsOptional()
  @IsString()
  instanceId?: string;

  @ApiPropertyOptional({ example: 'plan_premium' })
  @IsOptional()
  @IsString()
  planId?: string;

  @ApiPropertyOptional({ example: 'ubuntu-22.04' })
  @IsOptional()
  @IsString()
  image?: string;

  @ApiPropertyOptional({ example: 'npm ci && npm run build' })
  @IsOptional()
  @IsString()
  command?: string;
}

class RollbackReleaseDto {
  @ApiProperty({ example: 'dep_rollback_abc123' })
  @IsString()
  @MaxLength(128)
  deploymentId!: string;
}

class SubmitReleaseDto {
  @ApiProperty({ example: 'dep_abc123' })
  @IsString()
  @MaxLength(128)
  deploymentId!: string;

  @ApiProperty({ example: 'instance_abc123' })
  @IsString()
  @MaxLength(128)
  instanceId!: string;

  @ApiProperty({ example: 'proj_abc123', description: 'Deplogram project whose isolated route and process run on the shared workspace cluster' })
  @IsString()
  @MaxLength(128)
  projectId!: string;

  @ApiProperty({ description: 'Base64-encoded .tar.gz artifact; maximum decoded size 25 MiB' })
  @IsString()
  @MaxLength(35_000_000)
  artifactBase64!: string;

  @ApiPropertyOptional({ example: 'npm ci', description: 'Dependency installation command executed before the build command' })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  installCommand?: string;

  @ApiPropertyOptional({ example: 'npm run build', description: 'Runs in the isolated customer instance before the built artifact is frozen' })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  buildCommand?: string;

  @ApiPropertyOptional({ example: 'dist', description: 'Relative path to the generated application output' })
  @IsOptional()
  @IsString()
  @MaxLength(256)
  outputDirectory?: string;

  @ApiPropertyOptional({ example: 'apps/web' })
  @IsOptional()
  @IsString()
  @MaxLength(256)
  rootDirectory?: string;

  @ApiPropertyOptional({ description: 'Set true for GitHub tarball archives containing one wrapper directory' })
  @IsOptional()
  @IsBoolean()
  stripTopLevel?: boolean;

  @ApiProperty({ example: '64-character SHA-256 digest' })
  @IsString()
  @Matches(/^[a-f0-9]{64}$/i)
  sha256!: string;

  @ApiPropertyOptional({ description: 'Application environment variables; encrypted at rest and never returned by the release status API' })
  @IsOptional()
  @IsObject()
  env?: Record<string, string>;

  @ApiProperty({ example: 'npm start' })
  @IsString()
  @MaxLength(1000)
  startCommand!: string;

  @ApiProperty({ example: 3000 })
  @IsInt()
  @Min(1)
  @Max(65535)
  port!: number;

  @ApiPropertyOptional({ example: '/health' })
  @IsOptional()
  @IsString()
  @MaxLength(256)
  healthPath?: string;

  @ApiPropertyOptional({ type: [String], description: 'Custom hostnames routed to this project on the shared cluster' })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @MaxLength(253, { each: true })
  customDomains?: string[];
}

@ApiTags('Partners')
@ApiCookieAuth('access-cookie')
@ApiBearerAuth('bearer')
@Controller('partner')
export class BuildsController {
  constructor(
    private readonly builds: BuildsService,
    private readonly logs: LogsService,
    private readonly releases: ReleaseDeploymentsService,
  ) {}


  @Post('releases')
  @Audit({ action: 'partner.release.submit', resource: 'DeplogramRelease' })
  @ApiOperation({
    summary: 'Upload an immutable deployment artifact and activate it on a partner-owned NairaCloud instance',
    description: 'Accepts a gzip tar artifact (25 MiB maximum). The worker verifies its SHA-256, stages it on a separate port, checks health, then atomically switches only this project's edge route. Other projects on the same instance remain live.',
  })
  async submitRelease(@CurrentUser() user: AuthenticatedUser, @Body() dto: SubmitReleaseDto) {
    return this.releases.submit(user.id, dto);
  }

  @Post('releases/:id/rollback')
  @Audit({ action: 'partner.release.rollback', resource: 'DeplogramRelease' })
  @ApiOperation({
    summary: 'Create a rollback deployment from a previously activated immutable artifact',
    description: 'Reuses the stored artifact bytes; no source checkout or rebuild is performed.',
  })
  async rollbackRelease(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() body: RollbackReleaseDto,
  ) {
    return this.releases.rollback(user.id, id, body.deploymentId);
  }

  @Get('releases/:id')
  @Audit({ action: 'partner.release.read', resource: 'DeplogramRelease' })
  @ApiOperation({ summary: 'Get deployment release status' })
  async getRelease(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.releases.get(id, user.id);
  }

  @Post('builds')
  @ApiOperation({
    summary:
      'Trigger a build (deployment) for one of your users. Code is built on a provisioned instance and build output streams live.',
  })
  async triggerBuild(@CurrentUser() user: AuthenticatedUser, @Body() dto: TriggerBuildDto) {
    const partner = (await PartnerProgramModel.findById(user.id).lean()) as any;
    if (!partner) {
      throw new AppError('NOT_FOUND', 'Partner program not found', 404);
    }
    return this.builds.triggerBuild(
      {
        partnerId: user.id,
        deploymentId: dto.deploymentId,
        branch: dto.branch || 'main',
        ref: dto.ref || '',
        instanceId: dto.instanceId,
        planId: dto.planId,
        image: dto.image,
        command: dto.command,
      },
      partner.contactEmail,
      partner.companyName,
    );
  }

  @Get('builds')
  @ApiOperation({ summary: 'List builds for your partner program.' })
  async listBuilds(
    @CurrentUser() user: AuthenticatedUser,
    @Query() q: PaginationQueryDto & { status?: string; deploymentId?: string },
  ) {
    const { page = 1, limit = 20 } = q;
    return this.builds.listBuilds(user.id, Number(page), Number(limit), {
      status: q.status,
      deploymentId: q.deploymentId,
    });
  }

  @Get('builds/:id')
  @ApiOperation({ summary: 'Get build status and accumulated logs.' })
  async getBuild(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.builds.getBuild(id, user.id);
  }

  @Delete('builds/:id')
  @ApiOperation({ summary: 'Cancel a pending/running build (if still cancellable).' })
  async cancelBuild(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.builds.cancelBuild(id, user.id);
  }

  @Get('builds/:id/logs')
  @ApiOperation({
    summary:
      'Live SSE stream of build output for this build. Reconnect with ?afterChunkNumber=N to resume.',
  })
  async liveBuildLogs(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Response,
    @Query('afterChunkNumber') afterChunkNumber: string,
  ) {
    const build = await this.builds.getBuild(id, user.id);
    const stream = await this.logs.getStream(build.logStreamId, user.id);
    if (stream.status === 'closed') {
      res.setHeader('X-Stream-Closed', 'true');
    }

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();

    const after = afterChunkNumber !== undefined ? Number(afterChunkNumber) : null;

    const send = (event: string, data: unknown) => {
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    const lastSeen = await this.logs.listChunks(build.logStreamId, after, 1000);
    for (const c of lastSeen.chunks) {
      send('chunk', c);
    }

    let lastChunkNumber = lastSeen.lastChunkNumber;
    const controller = new AbortController();
    res.on('close', () => controller.abort());

    while (!controller.signal.aborted) {
      if (
        stream.status === 'closed' &&
        lastChunkNumber >= (await this.logs.countChunks(build.logStreamId))
      ) {
        break;
      }
      try {
        const result = await this.logs.listChunks(build.logStreamId, lastChunkNumber, 100);
        if (result.chunks.length > 0) {
          for (const c of result.chunks) {
            send('chunk', c);
          }
          lastChunkNumber = result.lastChunkNumber;
        }
      } catch (err) {
        send('error', { message: (err as Error).message });
      }
      await new Promise((r) => setTimeout(r, 2500));
    }

    send('done', { closedAt: new Date().toISOString() });
    res.end();
  }
}
