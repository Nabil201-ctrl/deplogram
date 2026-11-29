import { Module } from '@nestjs/common';
import { CookieConsentController } from './cookie-consent.controller';
import { CookieConsentService } from './cookie-consent.service';

@Module({
  controllers: [CookieConsentController],
  providers: [CookieConsentService],
  exports: [CookieConsentService],
})
export class CookieConsentModule {}
