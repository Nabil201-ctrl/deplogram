import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { QUEUES } from '@nairacloud/common';
import { SubscriptionsService } from '../../subscriptions/subscriptions.service';

@Processor(QUEUES.SUBSCRIPTION_CRON)
export class SubscriptionCronProcessor extends WorkerHost {
  private readonly logger = new Logger(SubscriptionCronProcessor.name);

  constructor(private readonly subscriptions: SubscriptionsService) {
    super();
  }

  async process(): Promise<void> {
    const result = await this.subscriptions.dailySweep();
    this.logger.log(`sweep ${JSON.stringify(result)}`);
    const reminders = await this.subscriptions.sendExpiryReminders();
    this.logger.log(`expiry reminders ${JSON.stringify(reminders)}`);
  }
}
