import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Job } from 'bullmq';
import { JOBS, QUEUES } from '@nairacloud/common';
import { NotificationsService } from '../../notifications/notifications.service';
import { MailService } from '../../mail/mail.service';

@Processor(QUEUES.NOTIFICATIONS)
export class NotificationsProcessor extends WorkerHost {
  constructor(
    private readonly notifications: NotificationsService,
    private readonly mail: MailService,
  ) {
    super();
  }

  async process(
    job: Job<{
      userId?: string;
      type?: string;
      title?: string;
      body?: string;
      metadata?: object;
      to?: string;
      subject?: string;
      html?: string;
      text?: string;
    }>,
  ): Promise<void> {
    if (job.name === JOBS.SEND_IN_APP && job.data.userId) {
      await this.notifications.deliverInApp(
        job.data.userId,
        job.data.type ?? 'generic',
        job.data.title ?? '',
        job.data.body ?? '',
        job.data.metadata,
      );
      return;
    }
    if (job.data.to && job.data.subject) {
      await this.mail.send({
        to: job.data.to,
        subject: job.data.subject,
        html: job.data.html ?? job.data.text ?? '',
        text: job.data.text,
      });
    }
  }
}
