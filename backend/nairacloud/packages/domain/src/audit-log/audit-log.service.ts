import { Injectable } from '@nestjs/common';
import { paginationMeta } from '@nairacloud/common';
import { AuditLogModel } from '@nairacloud/mongoose';

@Injectable()
export class AuditLogService {
  write(entry: {
    userId?: string | null;
    action: string;
    resource: string;
    metadata?: object;
    ip?: string;
    userAgent?: string;
  }) {
    return AuditLogModel.create(entry);
  }

  async list(page: number, limit: number, q?: { userId?: string; resource?: string }) {
    const where = {
      ...(q?.userId ? { userId: q.userId } : {}),
      ...(q?.resource ? { resource: q.resource } : {}),
    };
    const [total, items] = await Promise.all([
      AuditLogModel.countDocuments(where),
      AuditLogModel.find(where)
        .sort({ timestamp: 'desc' })
        .skip((page - 1) * limit)
        .limit(limit),
    ]);
    return { items, meta: paginationMeta(page, limit, total) };
  }
}
