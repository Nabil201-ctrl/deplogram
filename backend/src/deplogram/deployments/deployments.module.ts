import { Global, Module } from '@nestjs/common';

import { DatabaseService } from '../database/database.service.js';
import { DeploymentController } from './deployments.controller.js';
import { DeploymentService } from './deployments.service.js';

@Global()
@Module({
  controllers: [DeploymentController],
  providers: [DeploymentService, DatabaseService],
})
export class DeploymentsModule {}
