import { Module } from '@nestjs/common';
import { MailModule } from '../mail/mail.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { QueueModule } from '../queues/queue.module';
import { ReferralsController } from './referrals.controller';
import { ReferralService } from './referrals.service';

@Module({
  imports: [NotificationsModule, MailModule, QueueModule],
  controllers: [ReferralsController],
  providers: [ReferralService],
  exports: [ReferralService],
})
export class ReferralsModule {}
