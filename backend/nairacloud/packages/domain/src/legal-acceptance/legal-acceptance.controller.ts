import { Controller, Post, Get, Body, Query, Req, HttpCode, HttpStatus } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiBearerAuth, ApiBody, ApiQuery } from '@nestjs/swagger';
import { CurrentUser } from '@nairacloud/common';
import { LegalAcceptanceService, AcceptanceResult } from './legal-acceptance.service';

interface CurrentUserPayload {
  sub: string;
  email: string;
  role: string;
}

@ApiTags('Legal')
@Controller('legal')
export class LegalAcceptanceController {
  constructor(private readonly legalAcceptanceService: LegalAcceptanceService) {}

  @Post('accept')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Accept a legal document' })
  @ApiBody({
    schema: {
      type: 'object',
      required: ['documentType', 'version'],
      properties: {
        documentType: {
          type: 'string',
          enum: ['terms', 'privacy', 'cookies', 'acceptable-use', 'dpa'],
        },
        version: { type: 'string' },
      },
    },
  })
  @HttpCode(HttpStatus.OK)
  async accept(
    @CurrentUser() user: CurrentUserPayload,
    @Body() body: { documentType: string; version: string },
    @Req() req: any,
  ): Promise<AcceptanceResult> {
    return this.legalAcceptanceService.accept(
      user.sub,
      body.documentType as any,
      body.version,
      'settings',
      req.ip,
      req.get('user-agent'),
      req.headers['x-request-id'],
    );
  }

  @Post('accept-multiple')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Accept multiple legal documents at once (e.g., on signup)' })
  @ApiBody({
    schema: {
      type: 'object',
      required: ['acceptances'],
      properties: {
        acceptances: {
          type: 'array',
          items: {
            type: 'object',
            required: ['documentType', 'version'],
            properties: {
              documentType: {
                type: 'string',
                enum: ['terms', 'privacy', 'cookies', 'acceptable-use', 'dpa'],
              },
              version: { type: 'string' },
            },
          },
        },
      },
    },
  })
  @HttpCode(HttpStatus.OK)
  async acceptMultiple(
    @CurrentUser() user: CurrentUserPayload,
    @Body() body: { acceptances: Array<{ documentType: string; version: string }> },
    @Req() req: any,
  ): Promise<AcceptanceResult[]> {
    return this.legalAcceptanceService.acceptMultiple(
      user.sub,
      body.acceptances as any,
      'signup',
      req.ip,
      req.get('user-agent'),
      req.headers['x-request-id'],
    );
  }

  @Get('acceptances')
  @ApiBearerAuth()
  @ApiOperation({ summary: "Get current user's legal acceptances" })
  async getAcceptances(@CurrentUser() user: CurrentUserPayload) {
    return this.legalAcceptanceService.getUserAcceptances(user.sub);
  }

  @Get('pending')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Get documents user has not yet accepted (latest version)' })
  async getPending(@CurrentUser() user: CurrentUserPayload) {
    const pending = await this.legalAcceptanceService.getPendingAcceptances(user.sub);
    return { pending };
  }

  @Get('versions')
  @ApiOperation({ summary: 'Get current legal document versions' })
  async getVersions() {
    return this.legalAcceptanceService.getCurrentVersions();
  }

  @Post('force-reacceptance')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Admin: Force re-acceptance of a document (new version)' })
  @ApiBody({
    schema: {
      type: 'object',
      required: ['documentType', 'version'],
      properties: {
        documentType: {
          type: 'string',
          enum: ['terms', 'privacy', 'cookies', 'acceptable-use', 'dpa'],
        },
        version: { type: 'string' },
        requiresReacceptance: { type: 'boolean', default: true },
      },
    },
  })
  @HttpCode(HttpStatus.OK)
  async forceReacceptance(
    @CurrentUser() user: CurrentUserPayload,
    @Body() body: { documentType: string; version: string; requiresReacceptance?: boolean },
  ) {
    if (user.role !== 'ADMIN') {
      return { error: 'Forbidden' };
    }
    await this.legalAcceptanceService.forceReacceptance(
      body.documentType as any,
      body.version,
      body.requiresReacceptance ?? true,
    );
    return { success: true };
  }
}
