import { Module } from '@nestjs/common';
import { AlertsModule } from '../../alerts/alerts.module';
import { NodeOnboardingProcessor } from './node-onboarding.processor';
import { NodeOnboardingService } from './node-onboarding.service';

@Module({
  imports: [AlertsModule],
  providers: [NodeOnboardingService, NodeOnboardingProcessor],
  exports: [NodeOnboardingService],
})
export class NodeOnboardingModule {}
