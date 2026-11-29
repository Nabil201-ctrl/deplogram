import { Module } from '@nestjs/common';
import { ResourceGovernorService } from './resource-governor.service';

@Module({
  providers: [ResourceGovernorService],
  exports: [ResourceGovernorService],
})
export class SecurityModule {}
