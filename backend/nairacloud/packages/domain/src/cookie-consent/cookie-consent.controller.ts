import {
  Controller,
  Post,
  Get,
  Body,
  Query,
  Req,
  Headers,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import {
  ApiTags,
  ApiOperation,
  ApiBearerAuth,
  ApiBody,
  ApiQuery,
  ApiHeader,
} from '@nestjs/swagger';
import { Public, CurrentUser } from '@nairacloud/common';
import { CookieConsentService, ConsentCategories, ConsentRecord } from './cookie-consent.service';

interface CurrentUserPayload {
  sub: string;
  email: string;
  role: string;
}

@ApiTags('Legal')
@Controller('legal/cookies')
export class CookieConsentController {
  constructor(private readonly cookieConsentService: CookieConsentService) {}

  @Public()
  @Post('consent')
  @ApiOperation({ summary: 'Record cookie consent (public - for banner)' })
  @ApiBody({
    schema: {
      type: 'object',
      properties: {
        analytics: { type: 'boolean' },
        preferences: { type: 'boolean' },
        marketing: { type: 'boolean' },
        sessionId: { type: 'string' },
      },
    },
  })
  @HttpCode(HttpStatus.OK)
  async recordConsent(
    @Body()
    body: { analytics?: boolean; preferences?: boolean; marketing?: boolean; sessionId?: string },
    @Req() req: any,
    @CurrentUser() user: CurrentUserPayload | undefined,
  ): Promise<ConsentRecord> {
    return this.cookieConsentService.recordConsent(
      { analytics: body.analytics, preferences: body.preferences, marketing: body.marketing },
      {
        userId: user?.sub,
        sessionId: body.sessionId,
        ip: req.ip,
        userAgent: req.get('user-agent'),
        requestId: req.headers['x-request-id'],
      },
    );
  }

  @Public()
  @Post('withdraw')
  @ApiOperation({ summary: 'Withdraw cookie consent' })
  @ApiBody({
    schema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string' },
      },
    },
  })
  @HttpCode(HttpStatus.OK)
  async withdrawConsent(
    @Body() body: { sessionId?: string },
    @Req() req: any,
    @CurrentUser() user: CurrentUserPayload | undefined,
  ): Promise<ConsentRecord> {
    return this.cookieConsentService.withdrawConsent(
      { userId: user?.sub, sessionId: body.sessionId },
      { ip: req.ip, userAgent: req.get('user-agent'), requestId: req.headers['x-request-id'] },
    );
  }

  @Public()
  @Get('consent')
  @ApiOperation({ summary: 'Get current cookie consent for user/session' })
  @ApiQuery({ name: 'sessionId', required: false })
  async getConsent(
    @Query('sessionId') sessionId: string,
    @Req() req: any,
    @CurrentUser() user: CurrentUserPayload | undefined,
  ): Promise<ConsentRecord | null> {
    return this.cookieConsentService.getConsent({ userId: user?.sub, sessionId });
  }

  @Public()
  @Get('categories')
  @ApiOperation({
    summary: 'Get effective cookie categories for request (respects opt-out header)',
  })
  @ApiHeader({
    name: 'X-Cookie-Consent',
    description: 'Set to "essential-only" to opt out of optional cookies',
  })
  async getCategories(
    @Req() req: any,
    @CurrentUser() user: CurrentUserPayload | undefined,
    @Headers('x-cookie-consent') cookieConsentHeader: string,
  ): Promise<ConsentCategories> {
    const sessionId = req.cookies?.sessionId || req.headers['x-session-id'];
    return this.cookieConsentService.getConsentForRequest(user?.sub, sessionId, req.headers);
  }

  @Public()
  @Get('banner-version')
  @ApiOperation({ summary: 'Get current cookie banner version' })
  async getBannerVersion() {
    return { version: this.cookieConsentService.getBannerVersion() };
  }

  @Post('merge-session')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Merge anonymous session consent to authenticated user (call on login)',
  })
  @ApiBody({
    schema: {
      type: 'object',
      required: ['sessionId'],
      properties: { sessionId: { type: 'string' } },
    },
  })
  @HttpCode(HttpStatus.OK)
  async mergeSession(@Body() body: { sessionId: string }, @CurrentUser() user: CurrentUserPayload) {
    await this.cookieConsentService.mergeSessionToUser(body.sessionId, user.sub);
    return { success: true };
  }
}
