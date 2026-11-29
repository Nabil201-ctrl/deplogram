import { Module } from '@nestjs/common';

import { DeploymentTargetsController } from './deployment-targets.controller.js';
import { DeploymentTargetsService } from './deployment-targets.service.js';
import { NairaCloudAccountController } from './nairacloud-account.controller.js';
import { NairaCloudAccountService } from './nairacloud-account.service.js';

@Module({
  controllers: [DeploymentTargetsController, NairaCloudAccountController],
  providers: [DeploymentTargetsService, NairaCloudAccountService],
  exports: [DeploymentTargetsService, NairaCloudAccountService],
})
export class DeploymentTargetsModule {}
