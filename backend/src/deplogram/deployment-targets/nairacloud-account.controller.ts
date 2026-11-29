import { Body, Controller, Delete, Get, HttpCode, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import { ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';

import { requireUser } from '../auth/require-auth.js';
import { NairaCloudAccountService } from './nairacloud-account.service.js';

@ApiTags('deployment-targets')
@ApiCookieAuth('deplogram_session')
@Controller('v1/deployment-targets/nairacloud')
export class NairaCloudAccountController {
  constructor(private readonly accounts: NairaCloudAccountService) {}

  @Get()
  @HttpCode(200)
  @ApiOperation({ summary: 'Get the signed-in user’s linked NairaCloud account status' })
  status(@Req() request: Request) {
    return this.accounts.status(requireUser(request).id);
  }

  @Post()
  @HttpCode(200)
  @ApiOperation({
    summary: 'Link a customer-owned NairaCloud API key',
    description: 'The key is verified against the customer account and encrypted at rest. It is never returned.',
  })
  connect(@Req() request: Request, @Body() body: { apiKey?: string }) {
    return this.accounts.connect(requireUser(request).id, body?.apiKey ?? '');
  }

  @Delete()
  @HttpCode(200)
  @ApiOperation({ summary: 'Disconnect the signed-in user’s NairaCloud account' })
  disconnect(@Req() request: Request) {
    return this.accounts.disconnect(requireUser(request).id);
  }
}
