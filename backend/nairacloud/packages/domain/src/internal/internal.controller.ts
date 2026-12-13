import {
  Body,
  Controller,
  Get,
  Header,
  Param,
  Post,
  StreamableFile,
  UseGuards,
} from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsArray, IsNumber, IsOptional, IsString, ValidateNested } from 'class-validator';
import { AppError, Public, rawResponse, SkipCsrf } from '@nairacloud/common';
import { AgentJobModel, AgentJobStatus, AgentReleaseModel } from '@nairacloud/mongoose';
import { NodesService } from '../nodes/nodes.service';
import { UsageService } from '../usage/usage.service';
import { AgentHmacGuard } from './agent-hmac.guard';

class RegisterDto {
  @IsString() name!: string;
  @IsString() provider!: string;
  @IsString() region!: string;
  @IsOptional() @IsString() hostname?: string;
  @IsOptional() @IsString() agentVersion?: string;
  @IsNumber() totalCpu!: number;
  @IsNumber() totalRamMb!: number;
  @IsNumber() totalStorageGb!: number;
  @IsNumber() reservedCpu!: number;
  @IsNumber() reservedRamMb!: number;
  @IsNumber() reservedStorageGb!: number;
  @IsOptional() @IsNumber() usedCpu?: number;
  @IsOptional() @IsNumber() usedRamMb?: number;
  @IsOptional() @IsNumber() usedStorageGb?: number;
  @IsOptional() @IsNumber() instanceCount?: number;
}

class HeartbeatInstanceDto {
  @IsString() id!: string;
  @IsOptional() @IsNumber() sshPort?: number;
  @IsOptional() @IsString() image?: string;
  @IsOptional() @IsString() hostname?: string;
}

class HeartbeatDto {
  @IsOptional() @IsNumber() cpuPct?: number;
  @IsOptional() @IsNumber() ramUsedMb?: number;
  @IsOptional() @IsNumber() diskUsedGb?: number;
  @IsOptional() @IsNumber() networkMbps?: number;
  @IsOptional() @IsNumber() instanceCount?: number;
  @IsOptional() @IsNumber() usedCpu?: number;
  @IsOptional() @IsNumber() usedRamMb?: number;
  @IsOptional() @IsNumber() usedStorageGb?: number;
  @IsOptional() @IsString() agentVersion?: string;
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => HeartbeatInstanceDto)
  instances?: HeartbeatInstanceDto[];
}

class MetricsPushDto {
  @IsString() instanceId!: string;
  @IsNumber() cpuPct!: number;
  @IsNumber() ramMb!: number;
  @IsNumber() diskGb!: number;
  @IsNumber() networkMb!: number;
  @IsOptional() @IsNumber() networkInMb?: number;
  @IsOptional() @IsNumber() networkOutMb?: number;
  @IsOptional() @IsNumber() networkOutBytes?: number;
  @IsOptional() @IsString() networkCounterId?: string;
  @IsOptional() @IsNumber() diskIoMb?: number;
  @IsOptional() @IsNumber() pids?: number;
}

@ApiExcludeController()
@Public()
@SkipCsrf()
@UseGuards(AgentHmacGuard)
@Controller('internal')
export class InternalController {
  constructor(
    private readonly nodes: NodesService,
    private readonly usage: UsageService,
  ) {}

  @Post('nodes/register')
  register(@Body() dto: RegisterDto) {
    return this.nodes.register(dto);
  }

  @Post('nodes/:id/heartbeat')
  heartbeat(@Param('id') id: string, @Body() dto: HeartbeatDto) {
    return this.nodes.heartbeat(id, dto);
  }

  @Post('nodes/:id/metrics')
  async metrics(@Body() dto: MetricsPushDto) {
    await this.usage.ingest(dto.instanceId, dto);
    return { ok: true };
  }

  @Get('agent-releases/:id/binary')
  @Header('Content-Type', 'application/octet-stream')
  @Header('Cache-Control', 'no-store')
  async releaseBinary(@Param('id') id: string) {
    // Hydrated (not lean) so Mongoose casts the BSON Binary back into a real
    // Buffer; Buffer.from(Binary) would silently produce an empty payload.
    const release = await AgentReleaseModel.findById(id).select('data sha256 version');
    const data = release?.data as unknown as Buffer | undefined;
    if (!release || !data?.length) {
      throw new AppError('NOT_FOUND', 'Agent release not found', 404);
    }
    return rawResponse(new StreamableFile(data));
  }

  @Post('jobs/:jobId/ack')
  async ack(@Param('jobId') jobId: string) {
    await AgentJobModel.updateOne(
      { _id: jobId },
      { $set: { status: AgentJobStatus.ACKED, ackedAt: new Date() } },
    );
    return { ok: true };
  }

  @Post('jobs/:jobId/complete')
  async complete(@Param('jobId') jobId: string, @Body() body: Record<string, unknown>) {
    await AgentJobModel.updateOne(
      { _id: jobId },
      {
        $set: {
          status: AgentJobStatus.COMPLETED,
          completedAt: new Date(),
          payload: body as object,
        },
      },
    );
    return { ok: true };
  }

  @Post('jobs/:jobId/fail')
  async fail(@Param('jobId') jobId: string, @Body() body: { error?: string }) {
    await AgentJobModel.updateOne(
      { _id: jobId },
      { $set: { status: AgentJobStatus.FAILED, error: body.error } },
    );
    return { ok: true };
  }

  @Get('nodes/:id/security-mode')
  securityMode(@Param('id') nodeId: string) {
    // Read by the node's falco watchdog before it contains anything, so a
    // control-plane dry-run really is dry: unless this says "enforce" the
    // watchdog records + alerts but never stops the instance.
    return { nodeId, quarantineMode: this.nodes.quarantineMode };
  }

  @Post('nodes/:id/breakouts')
  async breakouts(
    @Param('id') id: string,
    @Body() body: { breakouts?: Array<Record<string, unknown>>; [key: string]: unknown },
  ) {
    // Accept both the batched shape the agent polls with
    // ({ breakouts: [...] }) and the single-event shape a webhook POSTs
    // (a bare BreakoutAttempt object).
    let items: Array<Record<string, unknown>>;
    if (Array.isArray(body?.breakouts)) {
      items = body.breakouts;
    } else if (body && (body.instanceId || body.dstIp || body.dstIP)) {
      items = [body];
    } else {
      items = [];
    }
    await this.nodes.ingestBreakouts(id, items);
    return { ok: true };
  }
}
