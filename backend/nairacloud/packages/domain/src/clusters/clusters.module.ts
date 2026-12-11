import { Module } from '@nestjs/common';
import { ClustersController } from './clusters.controller';
import { ClustersService } from './clusters.service';
import { SupportModule } from '../support/support.module';
import { InstancesModule } from '../instances/instances.module';

@Module({
  imports: [SupportModule, InstancesModule],
  controllers: [ClustersController],
  providers: [ClustersService],
  exports: [ClustersService],
})
export class ClustersModule {}
