import { Injectable, Inject } from '@nestjs/common';
import {
  AppError,
  SUPPORT_CATEGORIES,
  paginationMeta,
  SLA_CONFIG,
  QUEUES,
  JOBS,
} from '@nairacloud/common';
import { SupportMessageModel, SupportTicketModel } from '@nairacloud/mongoose';
import { Queue } from 'bullmq';

@Injectable()
export class SupportService {
  constructor(@Inject(`BullQueue_${QUEUES.SUPPORT}`) private readonly supportQueue: Queue) {}

  async create(
    userId: string,
    dto: { category: string; subject: string; body: string; priority?: string },
  ) {
    if (!SUPPORT_CATEGORIES.includes(dto.category as (typeof SUPPORT_CATEGORIES)[number])) {
      throw new AppError('INVALID_CATEGORY', 'Unknown support category', 400);
    }

    const priority = dto.priority ?? 'normal';
    const sla = SLA_CONFIG[priority as keyof typeof SLA_CONFIG] ?? SLA_CONFIG.normal;
    const now = new Date();
    const dueAt = new Date(now.getTime() + sla.resolutionHours * 60 * 60 * 1000);

    const ticket = await SupportTicketModel.create({
      userId,
      category: dto.category,
      subject: dto.subject,
      priority,
      dueAt,
    });

    await SupportMessageModel.create({ ticketId: ticket.id, authorId: userId, body: dto.body });
    const messages = await SupportMessageModel.find({ ticketId: ticket.id }).sort({ createdAt: 1 });

    await this.supportQueue.add(JOBS.AUTO_ASSIGN_TICKET, { ticketId: ticket.id }, { delay: 1000 });

    return { ...ticket.toJSON(), messages };
  }

  async list(userId: string, page: number, limit: number, role?: string) {
    const where = role === 'ADMIN' || role === 'SUPPORT' ? {} : { userId };
    const [total, items] = await Promise.all([
      SupportTicketModel.countDocuments(where),
      SupportTicketModel.find(where)
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit),
    ]);
    return { items, meta: paginationMeta(page, limit, total) };
  }

  async get(userId: string, id: string, role?: string) {
    const ticket = await SupportTicketModel.findById(id);
    if (!ticket) throw new AppError('NOT_FOUND', 'Ticket not found', 404);
    if (ticket.userId !== userId && role !== 'ADMIN' && role !== 'SUPPORT') {
      throw new AppError('NOT_FOUND', 'Ticket not found', 404);
    }
    const messages = await SupportMessageModel.find({ ticketId: id }).sort({ createdAt: 1 });
    return { ...ticket.toJSON(), messages };
  }

  async addMessage(userId: string, id: string, body: string, role?: string) {
    const ticket = await this.get(userId, id, role);
    const message = await SupportMessageModel.create({ ticketId: id, authorId: userId, body });

    if (!ticket.firstResponseAt && (role === 'ADMIN' || role === 'SUPPORT')) {
      await SupportTicketModel.updateOne({ _id: id }, { firstResponseAt: new Date() });
    }

    return message;
  }

  async patch(userId: string, id: string, status: string, role?: string) {
    await this.get(userId, id, role);
    if (!['open', 'pending', 'resolved'].includes(status)) {
      throw new AppError('BAD_REQUEST', 'Invalid status', 400);
    }
    const update: Record<string, any> = { status };
    if (status === 'resolved') {
      update.resolvedAt = new Date();
    }
    await SupportTicketModel.updateOne({ _id: id }, update);
    return SupportTicketModel.findById(id);
  }

  async assignTicket(ticketId: string, assigneeId: string, role?: string) {
    const ticket = await SupportTicketModel.findById(ticketId);
    if (!ticket) throw new AppError('NOT_FOUND', 'Ticket not found', 404);
    if (role !== 'ADMIN' && role !== 'SUPPORT') {
      throw new AppError('FORBIDDEN', 'Only admins can assign tickets', 403);
    }
    await SupportTicketModel.updateOne({ _id: ticketId }, { assigneeId, assignedAt: new Date() });
    return SupportTicketModel.findById(ticketId);
  }

  async autoAssignTicket(ticketId: string): Promise<void> {
    const ticket = await SupportTicketModel.findById(ticketId);
    if (!ticket || ticket.assigneeId) return;

    const assigneeId = await this.getNextAssignee(ticket.category);
    if (assigneeId) {
      await SupportTicketModel.updateOne({ _id: ticketId }, { assigneeId, assignedAt: new Date() });
    }
  }

  private async getNextAssignee(category: string): Promise<string | null> {
    const supportAgents = await SupportTicketModel.aggregate([
      { $match: { category, assigneeId: { $exists: true }, status: { $in: ['open', 'pending'] } } },
      { $group: { _id: '$assigneeId', count: { $sum: 1 } } },
      { $sort: { count: 1 } },
      { $limit: 1 },
    ]);

    if (supportAgents.length > 0) {
      return supportAgents[0]._id;
    }

    const allAgents = await SupportTicketModel.aggregate([
      { $match: { assigneeId: { $exists: true }, status: { $in: ['open', 'pending'] } } },
      { $group: { _id: '$assigneeId', count: { $sum: 1 } } },
      { $sort: { count: 1 } },
      { $limit: 1 },
    ]);

    return allAgents.length > 0 ? allAgents[0]._id : null;
  }

  async notifySlaBreach(ticketId: string): Promise<void> {
    const ticket = await SupportTicketModel.findById(ticketId);
    if (!ticket) return;

    console.log(`SLA BREACH ALERT: Ticket ${ticketId} (${ticket.subject}) has breached SLA`);
  }

  async getSlaStats(role?: string) {
    const where = role === 'ADMIN' || role === 'SUPPORT' ? {} : {};
    const now = new Date();

    const [total, breached, atRisk] = await Promise.all([
      SupportTicketModel.countDocuments({ ...where, status: { $in: ['open', 'pending'] } }),
      SupportTicketModel.countDocuments({
        ...where,
        slaBreachedAt: { $exists: true },
        status: { $in: ['open', 'pending'] },
      }),
      SupportTicketModel.countDocuments({
        ...where,
        dueAt: { $lt: new Date(now.getTime() + 2 * 60 * 60 * 1000) },
        slaBreachedAt: { $exists: false },
        status: { $in: ['open', 'pending'] },
      }),
    ]);

    return { total, breached, atRisk };
  }
}
