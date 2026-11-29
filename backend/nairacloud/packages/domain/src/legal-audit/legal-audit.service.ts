import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { LegalAuditLogDocument, LegalAuditEventType } from '@nairacloud/mongoose';

export interface AuditLogQuery {
  userId?: string;
  eventType?: LegalAuditEventType;
  documentType?: string;
  startDate?: Date;
  endDate?: Date;
  limit?: number;
  offset?: number;
}

@Injectable()
export class LegalAuditLogService {
  constructor(
    @InjectModel('LegalAuditLog') private readonly auditLogModel: Model<LegalAuditLogDocument>,
  ) {}

  async logEvent(
    eventType: LegalAuditEventType,
    options: {
      userId?: string;
      documentType?: string;
      documentVersion?: string;
      details?: Record<string, any>;
      ip?: string;
      userAgent?: string;
      requestId?: string;
      correlationId?: string;
    } = {},
  ) {
    return this.auditLogModel.create({
      eventType,
      userId: options.userId,
      documentType: options.documentType,
      documentVersion: options.documentVersion,
      details: options.details,
      ip: options.ip,
      userAgent: options.userAgent,
      requestId: options.requestId,
      correlationId: options.correlationId,
      timestamp: new Date(),
    });
  }

  async queryLogs(query: AuditLogQuery) {
    const filter: any = {};

    if (query.userId) filter.userId = query.userId;
    if (query.eventType) filter.eventType = query.eventType;
    if (query.documentType) filter.documentType = query.documentType;
    if (query.startDate || query.endDate) {
      filter.timestamp = {};
      if (query.startDate) filter.timestamp.$gte = query.startDate;
      if (query.endDate) filter.timestamp.$lte = query.endDate;
    }

    const limit = Math.min(query.limit || 100, 1000);
    const offset = query.offset || 0;

    const [logs, total] = await Promise.all([
      this.auditLogModel.find(filter).sort({ timestamp: -1 }).skip(offset).limit(limit).lean(),
      this.auditLogModel.countDocuments(filter),
    ]);

    return { logs, total, limit, offset };
  }

  async getUserAuditTrail(userId: string, limit = 100) {
    return this.auditLogModel.find({ userId }).sort({ timestamp: -1 }).limit(limit).lean();
  }

  async getEventTypes() {
    return Object.values(LegalAuditEventType);
  }

  async getStats(filters: { startDate?: Date; endDate?: Date } = {}) {
    const match: any = {};
    if (filters.startDate || filters.endDate) {
      match.timestamp = {};
      if (filters.startDate) match.timestamp.$gte = filters.startDate;
      if (filters.endDate) match.timestamp.$lte = filters.endDate;
    }

    const stats = await this.auditLogModel.aggregate([
      { $match: match },
      { $group: { _id: '$eventType', count: { $sum: 1 } } },
      { $sort: { count: -1 } },
    ]);

    return stats;
  }
}
