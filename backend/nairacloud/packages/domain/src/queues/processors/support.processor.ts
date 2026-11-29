import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { Job, Queue } from 'bullmq';
import { JOBS, QUEUES, SLA_CONFIG } from '@nairacloud/common';
import { SupportTicketModel } from '@nairacloud/mongoose';
import { SupportService } from '../../support/support.service';

@Processor(QUEUES.SUPPORT)
export class SupportProcessor extends WorkerHost {
  private readonly logger = new Logger(SupportProcessor.name);

  constructor(
    private readonly support: SupportService,
    @InjectQueue(QUEUES.SUPPORT) private readonly queue: Queue,
  ) {
    super();
  }

  async process(job: Job): Promise<void> {
    this.logger.log(`job=${job.name} id=${job.id}`);
    switch (job.name) {
      case JOBS.SLA_CHECK:
        await this.checkSlaBreaches();
        return;
      case JOBS.SLA_BREACH_ALERT:
        await this.handleSlaBreachAlert(job.data.ticketId);
        return;
      case JOBS.AUTO_ASSIGN_TICKET:
        await this.support.autoAssignTicket(job.data.ticketId);
        return;
      default:
        this.logger.warn(`Unknown job: ${job.name}`);
    }
  }

  private async checkSlaBreaches(): Promise<void> {
    const now = new Date();
    const tickets = await SupportTicketModel.find({
      status: { $in: ['open', 'pending'] },
      $or: [
        { dueAt: { $lt: now }, slaBreachedAt: { $exists: false } },
        {
          firstResponseAt: { $exists: false },
          createdAt: { $lt: new Date(now.getTime() - 24 * 60 * 60 * 1000) },
        },
      ],
    });

    for (const ticket of tickets) {
      await this.queue.add(
        JOBS.SLA_BREACH_ALERT,
        { ticketId: ticket.id },
        { attempts: 3, backoff: 5000 },
      );
    }
  }

  private async handleSlaBreachAlert(ticketId: string): Promise<void> {
    const ticket = await SupportTicketModel.findById(ticketId);
    if (!ticket || ticket.slaBreachedAt) return;

    await SupportTicketModel.updateOne({ _id: ticketId }, { slaBreachedAt: new Date() });
    this.logger.warn(`SLA breached for ticket ${ticketId}`);

    await this.support.notifySlaBreach(ticketId);
  }
}
