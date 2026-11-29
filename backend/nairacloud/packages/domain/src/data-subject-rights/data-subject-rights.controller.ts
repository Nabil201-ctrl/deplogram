import {
  Controller,
  Post,
  Get,
  Param,
  Body,
  Query,
  Req,
  HttpCode,
  HttpStatus,
  Res,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiBearerAuth, ApiBody, ApiParam, ApiQuery } from '@nestjs/swagger';
import { CurrentUser, Public } from '@nairacloud/common';
import { Response } from 'express';
import { DataSubjectRightsService } from './data-subject-rights.service';

interface CurrentUserPayload {
  sub: string;
  email: string;
  role: string;
}

@ApiTags('Legal')
@Controller('legal/dsar')
export class DataSubjectRightsController {
  constructor(private readonly dsarService: DataSubjectRightsService) {}

  @Post('request')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Submit a data subject access request (GDPR Art. 15-22)' })
  @ApiBody({
    schema: {
      type: 'object',
      required: ['type'],
      properties: {
        type: {
          type: 'string',
          enum: [
            'access',
            'rectification',
            'erasure',
            'portability',
            'restriction',
            'objection',
            'withdraw-consent',
          ],
        },
        requestData: { type: 'object' },
      },
    },
  })
  @HttpCode(HttpStatus.ACCEPTED)
  async submitRequest(
    @CurrentUser() user: CurrentUserPayload,
    @Body() body: { type: string; requestData?: Record<string, any> },
    @Req() req: any,
  ) {
    return this.dsarService.submitRequest(
      user.sub,
      body.type as any,
      body.requestData || {},
      req.ip,
      req.get('user-agent'),
      req.headers['x-request-id'],
    );
  }

  @Public()
  @Get('verify')
  @ApiOperation({ summary: 'Verify DSAR request via email token' })
  @ApiQuery({ name: 'token', required: true })
  async verifyRequest(@Query('token') token: string, @Req() req: any) {
    return this.dsarService.verifyRequest(
      token,
      req.ip,
      req.get('user-agent'),
      req.headers['x-request-id'],
    );
  }

  @Get('requests')
  @ApiBearerAuth()
  @ApiOperation({ summary: "List user's DSAR requests" })
  async listRequests(@CurrentUser() user: CurrentUserPayload) {
    return this.dsarService.listUserRequests(user.sub);
  }

  @Get('requests/:requestId')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Get DSAR request status' })
  @ApiParam({ name: 'requestId' })
  async getRequest(@CurrentUser() user: CurrentUserPayload, @Param('requestId') requestId: string) {
    return this.dsarService.getRequestStatus(user.sub, requestId);
  }

  @Get('requests/:requestId/download')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Download completed data export' })
  @ApiParam({ name: 'requestId' })
  async downloadExport(
    @CurrentUser() user: CurrentUserPayload,
    @Param('requestId') requestId: string,
    @Res() res: Response,
  ) {
    const data = await this.dsarService.downloadExport(user.sub, requestId);
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Content-Disposition', `attachment; filename="data-export-${requestId}.json"`);
    res.send(JSON.stringify(data, null, 2));
  }

  @Post('requests/:requestId/cancel')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Cancel a pending DSAR request' })
  @ApiParam({ name: 'requestId' })
  @HttpCode(HttpStatus.OK)
  async cancelRequest(
    @CurrentUser() user: CurrentUserPayload,
    @Param('requestId') requestId: string,
  ) {
    return this.dsarService.cancelRequest(user.sub, requestId);
  }
}
