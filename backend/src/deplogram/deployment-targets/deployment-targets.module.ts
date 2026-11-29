import { Module } from '@nestjs/common';

import { DeploymentTargetsController } from './deployment-targets.controller.js';
import { DeploymentTargetsService } from './deployment-targets.service.js';

@Module({
  controllers: [DeploymentTargetsController],
  providers: [DeploymentTargetsService],
  exports: [DeploymentTargetsService],
})
export class DeploymentTargetsModule {}
