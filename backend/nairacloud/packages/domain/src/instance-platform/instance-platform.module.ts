import { Module } from '@nestjs/common';
import { InstancePlatformService } from './bridges';

@Module({
  providers: [InstancePlatformService],
  exports: [InstancePlatformService],
})
export class InstancePlatformModule {}
