import { Injectable, Logger } from '@nestjs/common';
import { AppError, randomToken } from '@nairacloud/common';
import {
  BuildLogDocument,
  BuildLogModel,
  BuildLogStreamChunkModel,
  BuildLogStreamModel,
} from '@nairacloud/mongoose';

const MAX_LOG_SIZE_BYTES = 2_000_000; // 2MB per log

@Injectable()
export class LogsService {
  private readonly logger = new Logger(LogsService.name);

  async storeLog(
    input: {
      partnerId: string;
      instanceId?: string;
      deploymentId?: string;
      kind?: 'build' | 'deploy' | 'runtime';
      title?: string;
      logText: string;
      metadata?: Record<string, unknown>;
    },
    uploadedBy: string,
  ): Promise<{ id: string; sizeBytes: number; createdAt: string }> {
    const text = input.logText.slice(0, MAX_LOG_SIZE_BYTES);
    if (!text || text.length === 0) {
      throw new AppError('VALIDATION_ERROR', 'Build log text is required', 400);
    }
    const sizeBytes = Buffer.byteLength(text, 'utf8');
    if (sizeBytes > MAX_LOG_SIZE_BYTES) {
      throw new AppError(
        'PAYLOAD_TOO_LARGE',
        `Log too large: ${sizeBytes} bytes (max ${MAX_LOG_SIZE_BYTES})`,
        413,
      );
    }

    const log = await BuildLogModel.create({
      partnerId: input.partnerId,
      instanceId: input.instanceId ?? null,
      deploymentId: input.deploymentId ?? null,
      kind: input.kind ?? 'build',
      title: input.title ?? null,
      logText: text,
      sizeBytes,
      metadata: input.metadata ?? null,
    });

    this.logger.log(
      `Build log stored: ${input.title || '—'} (${sizeBytes} bytes) for partner ${input.partnerId}`,
    );
    return {
      id: String(log._id),
      sizeBytes,
      createdAt: log.createdAt.toISOString(),
    };
  }

  async listLogs(partnerId: string, page: number, limit: number) {
    const [total, rows] = await Promise.all([
      BuildLogModel.countDocuments({ partnerId }),
      BuildLogModel.find({ partnerId })
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
    ]);
    return {
      items: rows.map((l: any) => ({
        id: String(l._id),
        kind: l.kind,
        title: l.title ?? '—',
        instanceId: l.instanceId ?? null,
        deploymentId: l.deploymentId ?? null,
        sizeBytes: l.sizeBytes,
        createdAt: l.createdAt.toISOString(),
      })),
      meta: { page, limit, total },
    };
  }

  async getLog(
    logId: string,
    partnerId: string,
  ): Promise<{
    id: string;
    kind: string;
    title: string | null;
    instanceId: string | null;
    deploymentId: string | null;
    logText: string;
    sizeBytes: number;
    createdAt: string;
  }> {
    const log = (await BuildLogModel.findOne({ _id: logId, partnerId }).lean()) as unknown as any;
    if (!log) {
      throw new AppError('NOT_FOUND', 'Build log not found', 404);
    }
    return {
      id: String(log._id),
      kind: log.kind,
      title: log.title ?? null,
      instanceId: log.instanceId ?? null,
      deploymentId: log.deploymentId ?? null,
      logText: log.logText,
      sizeBytes: log.sizeBytes,
      createdAt: log.createdAt.toISOString(),
    };
  }

  async deleteLog(logId: string, partnerId: string) {
    const log = await BuildLogModel.findOne({ _id: logId, partnerId });
    if (!log) {
      throw new AppError('NOT_FOUND', 'Build log not found', 404);
    }
    await BuildLogModel.deleteOne({ _id: logId });
    return { deleted: true, id: String(log._id) };
  }

  async adminListLogs(partnerId: string, page: number, limit: number) {
    return this.listLogs(partnerId, page, limit);
  }

  // ---------- Live build-log streaming (for customer dashboards) ----------

  async createStream(input: {
    partnerId: string;
    deploymentId?: string;
    title?: string;
  }): Promise<{ streamId: string; createdAt: string }> {
    const stream = await BuildLogStreamModel.create({
      streamId: `stream_${Date.now()}_${randomToken(8)}`,
      deploymentId: input.deploymentId ?? null,
      partnerId: input.partnerId,
      title: input.title ?? null,
    });
    return { streamId: stream.streamId, createdAt: stream.createdAt.toISOString() };
  }

  async appendChunk(
    streamId: string,
    content: string,
    metadata?: { step?: 'clone' | 'install' | 'build' | 'deploy' | 'runtime'; stream?: 'stdout' | 'stderr' },
  ): Promise<{ chunkNumber: number }> {
    const stream = (await BuildLogStreamModel.findOne({ streamId }).lean()) as unknown as any;
    if (!stream) {
      throw new AppError('NOT_FOUND', 'Log stream not found', 404);
    }
    if (stream.status !== 'active') {
      throw new AppError('VALIDATION_ERROR', 'Log stream is closed', 400);
    }
    if (content.length > 65_536) {
      throw new AppError(
        'PAYLOAD_TOO_LARGE',
        `Chunk too large: ${content.length} bytes (max 65536)`,
        413,
      );
    }

    const last = (await BuildLogStreamChunkModel.findOne({ streamId })
      .sort({ chunkNumber: -1 })
      .lean()) as unknown as any;
    const chunkNumber = (last?.chunkNumber ?? -1) + 1;

    await BuildLogStreamChunkModel.create({
      streamId,
      chunkNumber,
      content,
      ...(metadata?.step ? { step: metadata.step } : {}),
      ...(metadata?.stream ? { stream: metadata.stream } : {}),
    });

    return { chunkNumber };
  }

  async closeStream(streamId: string): Promise<{ closedAt: string }> {
    const stream = await BuildLogStreamModel.findOneAndUpdate(
      { streamId, status: 'active' },
      { $set: { status: 'closed', closedAt: new Date(), updatedAt: new Date() } },
      { returnDocument: 'after' },
    );
    if (!stream) {
      throw new AppError('NOT_FOUND', 'Log stream not found', 404);
    }
    return { closedAt: stream.closedAt.toISOString() };
  }

  async getStream(streamId: string, partnerId: string) {
    const stream = (await BuildLogStreamModel.findOne({
      streamId,
      partnerId,
    }).lean()) as unknown as any;
    if (!stream) {
      throw new AppError('NOT_FOUND', 'Log stream not found', 404);
    }
    return {
      streamId: stream.streamId,
      deploymentId: stream.deploymentId,
      title: stream.title ?? null,
      status: stream.status,
      startedAt: stream.startedAt.toISOString(),
      closedAt: stream.closedAt?.toISOString?.() ?? null,
    };
  }

  async listChunks(
    streamId: string,
    afterChunkNumber: number | null,
    limit: number,
  ): Promise<{
    chunks: {
      chunkNumber: number;
      content: string;
      createdAt: string;
      step: 'clone' | 'install' | 'build' | 'deploy' | 'runtime' | null;
      stream: 'stdout' | 'stderr';
    }[];
    lastChunkNumber: number;
  }> {
    const where: { streamId: string; chunkNumber?: { $gt: number } } = { streamId };
    if (afterChunkNumber !== null) {
      where.chunkNumber = { $gt: afterChunkNumber };
    }
    const chunks = (await BuildLogStreamChunkModel.find(where)
      .sort({ chunkNumber: 1 })
      .limit(limit)
      .lean()) as unknown as { chunkNumber: number; content: string; createdAt: Date; step?: string | null; stream?: string | null }[];

    const last = (await BuildLogStreamChunkModel.findOne({ streamId })
      .sort({ chunkNumber: -1 })
      .lean()) as unknown as any;
    return {
      chunks: chunks.map((c) => ({
        chunkNumber: c.chunkNumber,
        content: c.content,
        createdAt: c.createdAt.toISOString(),
        step: (c.step as 'clone' | 'install' | 'build' | 'deploy' | 'runtime' | undefined) ?? null,
        stream: c.stream === 'stderr' ? 'stderr' : 'stdout',
      })),
      lastChunkNumber: last?.chunkNumber ?? -1,
    };
  }

  async countChunks(streamId: string): Promise<number> {
    return BuildLogStreamChunkModel.countDocuments({ streamId });
  }
}
