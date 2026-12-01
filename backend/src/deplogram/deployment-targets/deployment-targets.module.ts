import { Module } from '@nestjs/common';

import { DeploymentTargetsController } from './deployment-targets.controller.js';
import { DeploymentTargetsService } from './deployment-targets.service.js';
import { NairaCloudControlPlaneClient } from '../infrastructure/nairacloud-control-plane.client.js';

@Module({
  controllers: [DeploymentTargetsController],
  providers: [DeploymentTargetsService, NairaCloudControlPlaneClient],
  exports: [DeploymentTargetsService],
})
export class DeploymentTargetsModule {}
