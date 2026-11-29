import { Body, Controller, Delete, Get, HttpCode, Param, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import { ApiBody, ApiCookieAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { IsNotEmpty, IsString, MaxLength } from 'class-validator';

import { requireUser } from '../auth/require-auth.js';
import { InfrastructureSshKeysService } from './infrastructure-ssh-keys.service.js';

class CreateInfrastructureSshKeyDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  name: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(16_384)
  publicKey: string;
}

@ApiTags('infrastructure-ssh-keys')
@ApiCookieAuth('deplogram_session')
@Controller('v1/infrastructure/ssh-keys')
export class InfrastructureSshKeysController {
  constructor(private readonly keys: InfrastructureSshKeysService) {}

  @Get()
  @HttpCode(200)
  @ApiOperation({ summary: 'List SSH public keys in the current Deplogram workspace' })
  @ApiResponse({ status: 200, description: 'Workspace SSH public keys' })
  list(@Req() request: Request) {
    return this.keys.list(requireUser(request).id);
  }

  @Delete(':id')
  @HttpCode(204)
  @ApiOperation({ summary: 'Delete an SSH public key from the current Deplogram workspace' })
  @ApiResponse({ status: 204, description: 'SSH public key deleted' })
  @ApiResponse({ status: 404, description: 'SSH key not found in the current workspace' })
  remove(@Req() request: Request, @Param('id') id: string) {
    return this.keys.remove(requireUser(request).id, id);
  }

  @Post()
  @HttpCode(201)
  @ApiOperation({ summary: 'Register an SSH public key in the current Deplogram workspace' })
  @ApiBody({ type: CreateInfrastructureSshKeyDto })
  @ApiResponse({ status: 201, description: 'SSH public key registered' })
  @ApiResponse({ status: 400, description: 'Invalid OpenSSH public key' })
  @ApiResponse({ status: 409, description: 'SSH key already exists in this workspace' })
  create(@Req() request: Request, @Body() body: CreateInfrastructureSshKeyDto) {
    return this.keys.create(requireUser(request).id, body);
  }
}
