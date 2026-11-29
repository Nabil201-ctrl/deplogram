import { Module } from '@nestjs/common';
import { NotificationsModule } from '../notifications/notifications.module';
import { PaystackModule } from '../billing/paystack.module';
import { UsageModule } from '../usage/usage.module';
import { SubscriptionsService } from './subscriptions.service';

@Module({
  imports: [NotificationsModule, PaystackModule, UsageModule],
  providers: [SubscriptionsService],
  exports: [SubscriptionsService],
})
export class SubscriptionsModule {}
