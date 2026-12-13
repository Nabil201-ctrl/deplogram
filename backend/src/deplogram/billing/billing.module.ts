import { Module } from '@nestjs/common';
import { PaystackClient } from './paystack.client.js';
import { BillingService } from './billing.service.js';
import { BillingController } from './billing.controller.js';
import { PlansModule } from '../plans/plans.module.js';

@Module({
  imports: [PlansModule],
  providers: [PaystackClient, BillingService],
  controllers: [BillingController],
  exports: [PaystackClient, BillingService],
})
export class BillingModule {}
