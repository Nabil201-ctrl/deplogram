import { Module, forwardRef } from '@nestjs/common';
import { NotificationsModule } from '../notifications/notifications.module';
import { PaystackModule } from '../billing/paystack.module';
import { ReferralsModule } from '../referrals/referrals.module';
import { SecurityModule } from '../security/security.module';
import { UsageModule } from '../usage/usage.module';
import { InstancesController } from './instances.controller';
import { InstancesService } from './instances.service';

@Module({
  imports: [
    forwardRef(() => NotificationsModule),
    forwardRef(() => UsageModule),
    PaystackModule,
    SecurityModule,
    ReferralsModule,
  ],
  controllers: [InstancesController],
  providers: [InstancesService],
  exports: [InstancesService],
})
export class InstancesModule {}
