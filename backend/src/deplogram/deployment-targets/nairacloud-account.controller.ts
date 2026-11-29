import { Body, Controller, Delete, Get, HttpCode, Param, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import { ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';

import { requireUser } from '../auth/require-auth.js';
import { NairaCloudAccountService } from './nairacloud-account.service.js';

@ApiTags('deployment-targets')
@ApiCookieAuth('deplogram_session')
@Controller('v1/deployment-targets/nairacloud')
export class NairaCloudAccountController {
  constructor(private readonly accounts: NairaCloudAccountService) {}

  @Get('instances')
  @HttpCode(200)
  @ApiOperation({ summary: 'List the signed-in customer’s NairaCloud instances' })
  instances(@Req() request: Request) {
    return this.accounts.listInstances(requireUser(request).id);
  }

  @Get('ssh-keys')
  @HttpCode(200)
  @ApiOperation({ summary: 'List SSH keys owned by the linked NairaCloud account' })
  sshKeys(@Req() request: Request) {
    return this.accounts.listSshKeys(requireUser(request).id);
  }

  @Post('instances')
  @HttpCode(201)
  @ApiOperation({
    summary: 'Create an unpaid NairaCloud instance under the customer account',
    description: 'Creates a pending instance with checkout payment. No payment is taken until the customer opens and completes the returned checkout flow.',
  })
  createInstance(
    @Req() request: Request,
    @Body() body: { planId?: string; hostname?: string; image?: string; region?: string; sshKeyId?: string },
  ) {
    return this.accounts.createInstance(requireUser(request).id, body ?? {});
  }

  @Post('instances/:id/checkout')
  @HttpCode(200)
  @ApiOperation({ summary: 'Create the NairaCloud checkout session for a customer-owned pending instance' })
  checkout(@Req() request: Request, @Param('id') id: string) {
    return this.accounts.createCheckout(requireUser(request).id, id);
  }

  @Get('plans')
  @HttpCode(200)
  @ApiOperation({ summary: 'List NairaCloud compute plans for a linked customer account' })
  plans(@Req() request: Request) {
    return this.accounts.listPlans(requireUser(request).id);
  }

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
