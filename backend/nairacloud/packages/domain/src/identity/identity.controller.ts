import { Body, Controller, Get, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Public, SkipCsrf } from '@nairacloud/common';
import { IdentityVerificationService } from './identity.service';
import {
  InitiateIdentityVerificationDto,
  VerifyIdentityDto,
  CheckIdentitySessionDto,
} from './identity.dto';

@ApiTags('Identity')
@Public()
@SkipCsrf()
@Throttle({ default: { limit: 10, ttl: 60_000 } })
@Controller('identity')
export class IdentityController {
  constructor(private readonly identity: IdentityVerificationService) {}

  @Post('initiate')
  @ApiOperation({
    summary: 'Send a 6-digit OTP to an email for identity verification',
  })
  initiate(@Body() dto: InitiateIdentityVerificationDto) {
    return this.identity.initiate(dto.email);
  }

  @Post('verify')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({
    summary: 'Verify the 6-digit OTP. Returns a sessionId for bot use.',
  })
  verify(@Body() dto: VerifyIdentityDto) {
    return this.identity.verify(dto.email, dto.otp);
  }

  @Get('check')
  @ApiOperation({
    summary: 'Check whether a sessionId is verified. Used by support bots to prove ownership.',
  })
  check(@Query('sessionId') sessionId: string) {
    return this.identity.check(sessionId);
  }
}
