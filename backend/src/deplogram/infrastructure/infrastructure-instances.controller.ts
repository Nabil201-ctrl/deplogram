import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import type { Request } from 'express';
import { Type } from 'class-transformer';
import {
  IsArray,
  IsInt,
  IsIn,
  IsObject,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import {
  ApiCookieAuth,
  ApiOperation,
  ApiParam,
  ApiQuery,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { requireUser } from '../auth/require-auth.js';
import { InfrastructureTenantMigrationService } from './infrastructure-tenant-migration.service.js';
import { NairaCloudControlPlaneClient } from './nairacloud-control-plane.client.js';

class InstanceListQuery {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10_000)
  page = 1;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit = 20;
}

class CreateManagedInstanceDto {
  @IsString()
  @MinLength(1)
  planId!: string;

  @IsString()
  image!: string;

  @IsOptional()
  @IsIn(['os', 'app'])
  imageType?: 'os' | 'app';

  @IsOptional()
  @IsString()
  @MinLength(3)
  @MaxLength(32)
  hostname?: string;

  @IsOptional()
  @IsString()
  region?: string;

  @IsOptional()
  @IsString()
  @MinLength(8)
  @MaxLength(128)
  @Matches(/^(?=.*[A-Za-z])(?=.*\d)(?=.*[!@#$%^&*()_+\-=\[\]{};':"\\|,.<>\/?]).+$/)
  rootPassword?: string;

  @IsOptional()
  @IsObject()
  env?: Record<string, string>;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  managedServices?: string[];
}

class InstanceActionDto {
  @IsString()
  @IsIn(['start', 'stop', 'restart'])
  action!: 'start' | 'stop' | 'restart';
}

@ApiTags('infrastructure-instances')
@ApiCookieAuth('deplogram_session')
@Controller('v1/infrastructure/instances')
export class InfrastructureInstancesController {
  constructor(
    private readonly migration: InfrastructureTenantMigrationService,
    private readonly controlPlane: NairaCloudControlPlaneClient,
  ) {}


  @Get('plans')
  @HttpCode(200)
  @ApiOperation({ summary: 'List available NairaCloud compute plans for the current workspace' })
  plans(@Req() request: Request) {
    return this.call(request, 'GET', '/plans');
  }

  @Get('usage')
  @HttpCode(200)
  @ApiOperation({ summary: 'Reconcile managed compute usage and monthly wholesale estimate for this workspace' })
  usage(@Req() request: Request) {
    return this.call(request, 'GET', '/usage');
  }

  @Get()
  @HttpCode(200)
  @ApiOperation({ summary: 'List managed compute instances in the current workspace' })
  @ApiQuery({ name: 'page', required: false, type: Number })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  list(@Req() request: Request, @Query() query: InstanceListQuery) {
    return this.call(
      request,
      'GET',
      `/instances?page=${Number(query.page) || 1}&limit=${Number(query.limit) || 20}`,
    );
  }

  @Get(':id')
  @HttpCode(200)
  @ApiOperation({ summary: 'Get a managed compute instance owned by the current workspace' })
  @ApiParam({ name: 'id', description: 'NairaCloud instance identifier' })
  @ApiResponse({ status: 404, description: 'Instance not found in the current workspace' })
  get(@Req() request: Request, @Param('id') id: string) {
    return this.call(request, 'GET', `/instances/${encodeURIComponent(id)}`);
  }

  @Post()
  @HttpCode(201)
  @ApiOperation({ summary: 'Provision a managed compute instance using the Deplogram billing principal' })
  create(@Req() request: Request, @Body() body: CreateManagedInstanceDto) {
    return this.call(request, 'POST', '/instances', body);
  }

  @Post(':id/actions')
  @HttpCode(202)
  @ApiOperation({ summary: 'Start, stop, or restart a workspace-owned managed instance' })
  action(
    @Req() request: Request,
    @Param('id') id: string,
    @Body() body: InstanceActionDto,
  ) {
    return this.call(request, 'POST', `/instances/${encodeURIComponent(id)}/actions`, body);
  }

  @Delete(':id')
  @HttpCode(202)
  @ApiOperation({ summary: 'Queue deletion of a workspace-owned managed instance' })
  remove(@Req() request: Request, @Param('id') id: string) {
    return this.call(request, 'DELETE', `/instances/${encodeURIComponent(id)}`);
  }

  private async call(
    request: Request,
    method: 'GET' | 'POST' | 'DELETE',
    suffix: string,
    payload?: unknown,
  ) {
    const user = requireUser(request);
    const mapping = await this.migration.resolveCurrentWorkspace(user.id, async (workspaceId) => {
      const result = await this.controlPlane.request<{ organizationId: string }>(
        'POST',
        `/internal/v1/platform/workspaces/${encodeURIComponent(workspaceId)}/organization`,
        {},
      );
      return result.organizationId;
    });
    const prefix =
      `/internal/v1/platform/workspaces/${encodeURIComponent(mapping.workspaceId)}` +
      `/organizations/${encodeURIComponent(mapping.legacyOrganizationId)}`;
    return this.controlPlane.request(method, `${prefix}${suffix}`, payload);
  }
}
