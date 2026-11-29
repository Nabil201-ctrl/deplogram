import { Body, Controller, Delete, Get, Param, Post, Query, Res } from '@nestjs/common';
import { Response } from 'express';
import {
  ApiCookieAuth,
  ApiOperation,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import {
  IsString,
  IsOptional,
  IsInt,
  MinLength,
  MaxLength,
  ValidateNested,
  IsIn,
} from 'class-validator';
import { Type } from 'class-transformer';
import { Audit, CurrentUser, type AuthenticatedUser, PaginationQueryDto } from '@nairacloud/common';
import { LogsService } from './logs.service';

class StoreLogDto {
  @ApiPropertyOptional({ example: 'dep_abc123' })
  @IsOptional()
  @IsString()
  deploymentId?: string;

  @ApiPropertyOptional({ example: 'inst_abc123' })
  @IsOptional()
  @IsString()
  instanceId?: string;

  @ApiPropertyOptional({ enum: ['build', 'deploy', 'runtime'] })
  @IsOptional()
  @IsIn(['build', 'deploy', 'runtime'])
  kind?: 'build' | 'deploy' | 'runtime';

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  title?: string;

  @ApiProperty({ minLength: 1 })
  @IsString()
  @MinLength(1)
  logText!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Object)
  metadata?: Record<string, unknown>;
}

class CreateStreamDto {
  @ApiPropertyOptional({ example: 'dep_abc123' })
  @IsOptional()
  @IsString()
  deploymentId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  title?: string;
}

class AppendChunkDto {
  @ApiProperty({ minLength: 1 })
  @IsString()
  @MinLength(1)
  chunk!: string;
}

@ApiTags('Partners')
@ApiCookieAuth('access-cookie')
@Controller('partner')
export class LogsController {
  constructor(private readonly logs: LogsService) {}

  @Post('logs')
  @ApiOperation({
    summary: 'Upload a build/deploy log for the authenticated partner. Max 2MB per log.',
  })
  async storeLog(@CurrentUser() user: AuthenticatedUser, @Body() dto: StoreLogDto) {
    return this.logs.storeLog(
      {
        partnerId: user.id,
        deploymentId: dto.deploymentId,
        instanceId: dto.instanceId,
        kind: dto.kind,
        title: dto.title,
        logText: dto.logText,
        metadata: dto.metadata,
      },
      user.id,
    );
  }

  @Get('logs')
  @ApiOperation({ summary: 'List build logs for the authenticated partner.' })
  async listLogs(
    @CurrentUser() user: AuthenticatedUser,
    @Query() q: PaginationQueryDto & { kind?: string },
  ) {
    const { page = 1, limit = 20 } = q;
    const items = await this.logs.listLogs(user.id, Number(page), Number(limit));
    const filtered = q.kind
      ? { ...items, items: items.items.filter((i: any) => i.kind === q.kind) }
      : items;
    return filtered;
  }

  @Get('logs/:id')
  @ApiOperation({ summary: 'Get a build log by ID (full text).' })
  async getLog(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.logs.getLog(id, user.id);
  }

  @Delete('logs/:id')
  @ApiOperation({ summary: 'Delete a build log (partner-only).' })
  async deleteLog(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.logs.deleteLog(id, user.id);
  }

  // ---------- Live build-log streaming (for partner customer dashboards) ----------

  @Post('logs/stream')
  @ApiOperation({
    summary:
      'Create a new live build-log stream. One stream per build; stream the chunks to your customer dashboard via SSE.',
  })
  async createStream(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateStreamDto) {
    return this.logs.createStream({
      partnerId: user.id,
      deploymentId: dto.deploymentId,
      title: dto.title,
    });
  }

  @Post('logs/stream/:streamId/chunk')
  @ApiOperation({ summary: 'Append a log chunk to a live build-log stream.' })
  async appendChunk(@Param('streamId') streamId: string, @Body() dto: AppendChunkDto) {
    return this.logs.appendChunk(streamId, dto.chunk);
  }

  @Delete('logs/stream/:streamId')
  @ApiOperation({ summary: 'Close a live build-log stream (no more chunks accepted).' })
  async closeStream(@Param('streamId') streamId: string) {
    return this.logs.closeStream(streamId);
  }

  @Get('logs/stream/:streamId')
  @ApiOperation({
    summary:
      'Live SSE stream of build-log chunks for this stream. Reconnect with ?afterChunkNumber=N to resume where you left off.',
  })
  async liveStream(
    @CurrentUser() user: AuthenticatedUser,
    @Param('streamId') streamId: string,
    @Res({ passthrough: true }) res: Response,
    @Query('afterChunkNumber') afterChunkNumber: string,
  ) {
    // Validate ownership: only the partner that owns the stream may read it.
    const stream = await this.logs.getStream(streamId, user.id);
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

    const lastSeen = await this.logs.listChunks(streamId, after, 1000);

    // Replay new historical chunks first.
    for (const c of lastSeen.chunks) {
      send('chunk', c);
    }

    let lastChunkNumber = lastSeen.lastChunkNumber;

    // Wait loop: poll for new chunks until the connection closes or the stream ends.
    const controller = new AbortController();
    res.on('close', () => controller.abort());

    while (!controller.signal.aborted) {
      if (
        stream.status === 'closed' &&
        lastChunkNumber >= (await this.logs.countChunks(streamId))
      ) {
        break;
      }
      try {
        const result = await this.logs.listChunks(streamId, lastChunkNumber, 100);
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
