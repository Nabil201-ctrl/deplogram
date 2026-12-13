import { Global, Module } from '@nestjs/common';

import { PlansModule } from '../plans/plans.module.js';
import { UsageController } from './usage.controller.js';
import { UsageService } from './usage.service.js';

@Global()
@Module({
  imports: [PlansModule],
  controllers: [UsageController],
  providers: [UsageService],
})
export class UsageModule {}
