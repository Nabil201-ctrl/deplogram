import { Global, Module } from '@nestjs/common';
import { PlatformDnsService } from './platform-dns.service';

@Global()
@Module({
  providers: [PlatformDnsService],
  exports: [PlatformDnsService],
})
export class PlatformDnsModule {}
