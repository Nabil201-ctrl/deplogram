import { Module } from '@nestjs/common';
import { InvoicesModule } from '../invoices/invoices.module';
import { SubscriptionsModule } from '../subscriptions/subscriptions.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { ReferralsModule } from '../referrals/referrals.module';
import { BillingController } from './billing.controller';
import { BillingService } from './billing.service';
import { PaystackModule } from './paystack.module';

@Module({
  imports: [
    PaystackModule,
    SubscriptionsModule,
    InvoicesModule,
    NotificationsModule,
    ReferralsModule,
  ],
  controllers: [BillingController],
  providers: [BillingService],
  exports: [BillingService, PaystackModule],
})
export class BillingModule {}
