import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { Job } from 'bullmq';
import { JOBS, QUEUES } from '@nairacloud/common';
import { BillingService } from '../../billing/billing.service';

@Processor(QUEUES.BILLING_WEBHOOKS)
export class BillingWebhookProcessor extends WorkerHost {
  private readonly logger = new Logger(BillingWebhookProcessor.name);

  constructor(private readonly billing: BillingService) {
    super();
  }

  async process(job: Job<{ event: string; data: Record<string, any> }>): Promise<void> {
    this.logger.log(`webhook ${job.data.event} ref=${job.data.data?.reference}`);
    await this.billing.processWebhook(job.data);
  }
}

/** Handles PAYMENT_RECONCILE on QUEUES.BILLING (repeatable every 5m). */
@Processor(QUEUES.BILLING)
export class BillingProcessor extends WorkerHost {
  private readonly logger = new Logger(BillingProcessor.name);

  constructor(private readonly billing: BillingService) {
    super();
  }

  async process(job: Job): Promise<void> {
    this.logger.log(`job=${job.name}`);
    if (job.name === JOBS.PAYMENT_RECONCILE) {
      await this.billing.reconcilePayments();
      return;
    }
    if (job.name === JOBS.VERIFY_PAYMENT) {
      const reference = (job.data as { reference?: string })?.reference ?? job.id;
      if (!reference) {
        this.logger.warn(`verify-payment job ${job.id} missing reference`);
        return;
      }
      await this.billing.retryVerification(reference);
      return;
    }
    this.logger.warn(`unknown billing job ${job.name}`);
  }
}
