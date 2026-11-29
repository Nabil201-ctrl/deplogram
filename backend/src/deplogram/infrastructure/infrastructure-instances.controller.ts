import {
  Body, Controller, Delete, Get, HttpCode, NotFoundException, Param, Post, Query, Req,
} from '@nestjs/common';
import type { Request } from 'express';
import { randomBytes } from 'node:crypto';
import { Type } from 'class-transformer';
import {
  IsArray, IsInt, IsIn, IsObject, IsOptional, IsString, Matches,
  Max, MaxLength, Min, MinLength,
} from 'class-validator';
import {
  ApiCookieAuth, ApiOperation, ApiParam, ApiQuery, ApiResponse, ApiTags,
} from '@nestjs/swagger';
import { requireUser } from '../auth/require-auth.js';
import { InfrastructureResourcesService } from './infrastructure-resources.service.js';
import { NairaCloudControlPlaneClient } from './nairacloud-control-plane.client.js';

class InstanceListQuery {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(10_000)
  page = 1;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100)
  limit = 20;
}

class CreateManagedInstanceDto {
  @IsString() @MinLength(1) @MaxLength(128)
  planId!: string;
  @IsString() @MinLength(1) @MaxLength(128)
  image!: string;
  @IsOptional() @IsIn(['os', 'app'])
  imageType?: 'os' | 'app';
  @IsOptional() @IsString() @MinLength(3) @MaxLength(32)
  hostname?: string;
  @IsOptional() @IsString()
  region?: string;
  @IsOptional() @IsString() @MinLength(8) @MaxLength(128)
  @Matches(/^(?=.*[A-Za-z])(?=.*\\d)(?=.*[!@#$%^&*()_+\\-=\\[\\]{};':"\\\\|,.<>\\/?]).+$/)
  rootPassword?: string;
  @IsOptional() @IsObject()
  env?: Record<string, string>;
  @IsOptional() @IsArray() @IsString({ each: true })
  managedServices?: string[];
}

class InstanceActionDto {
  @IsString() @IsIn(['start', 'stop', 'restart'])
  action!: 'start' | 'stop' | 'restart';
}

type UpstreamInstance = {
  id?: string;
  _id?: string;
  hostname?: string;
  status?: string;
  region?: string;
  plan?: { cpu?: number; ramMb?: number; storageGb?: number };
  cpu?: number;
  ramMb?: number;
  storageGb?: number;
  allocatedCpu?: number;
  allocatedRamMb?: number;
  allocatedStorageGb?: number;
};
type UpstreamCreateResult = {
  instance?: UpstreamInstance;
  next?: { action?: string; message?: string };
  partnerId?: string;
  effectivePrice?: number;
};

@ApiTags('infrastructure-instances')
@ApiCookieAuth('deplogram_session')
@Controller('v1/infrastructure/instances')
export class InfrastructureInstancesController {
  constructor(
    private readonly resources: InfrastructureResourcesService,
    private readonly controlPlane: NairaCloudControlPlaneClient,
  ) {}

  @Get('plans')
  @HttpCode(200)
  @ApiOperation({ summary: 'List NairaCloud compute plans available to the platform' })
  plans() {
    return this.controlPlane.request('GET', '/v1/plans');
  }

  @Get('usage')
  @HttpCode(200)
  @ApiOperation({ summary: 'Read usage for the platform billing principal' })
  async usage(@Req() request: Request) {
    const workspaceId = await this.resources.workspaceId(requireUser(request).id);
    return this.controlPlane.request('GET', '/v1/usage/summary', undefined, workspaceId);
  }

  @Get()
  @HttpCode(200)
  @ApiOperation({ summary: 'List only managed compute instances owned by the current workspace' })
  @ApiQuery({ name: 'page', required: false, type: Number })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  async list(@Req() request: Request, @Query() query: InstanceListQuery) {
    const userId = requireUser(request).id;
    const workspaceId = await this.resources.workspaceId(userId);
    const resources = (await this.resources.list(userId, 'instance')).filter((resource) => resource.provider === 'nairacloud' && resource.legacyResourceId);
    const start = (Math.max(1, Number(query.page) || 1) - 1) * (Number(query.limit) || 20);
    const page = resources.slice(start, start + (Number(query.limit) || 20));
    const items = await Promise.all(page.map(async (resource) => {
      if (!resource.legacyResourceId) return null;
      return this.controlPlane.request<UpstreamInstance>(
        'GET', `/v1/instances/${encodeURIComponent(resource.legacyResourceId)}`,
        undefined,
        workspaceId,
      );
    }));
    return {
      items: items.filter((item): item is UpstreamInstance => item !== null),
      meta: { page: Number(query.page) || 1, limit: Number(query.limit) || 20, total: resources.length },
    };
  }

  @Get(':id')
  @HttpCode(200)
  @ApiOperation({ summary: 'Get a managed compute instance owned by the current workspace' })
  @ApiParam({ name: 'id', description: 'Deplogram infrastructure resource identifier' })
  @ApiResponse({ status: 404, description: 'Instance not found in the current workspace' })
  async get(@Req() request: Request, @Param('id') id: string) {
    const userId = requireUser(request).id;
    const resource = await this.resources.get(userId, id);
    this.assertManagedInstance(resource);
    return this.controlPlane.request(
      'GET', `/v1/instances/${encodeURIComponent(resource.legacyResourceId)}`,
      undefined,
      await this.resources.workspaceId(userId),
    );
  }

  @Post()
  @HttpCode(201)
  @ApiOperation({ summary: 'Provision an instance under the platform partner billing principal' })
  async create(@Req() request: Request, @Body() body: CreateManagedInstanceDto) {
    const userId = requireUser(request).id;
    const workspaceId = await this.resources.workspaceId(userId);
    const generatedPassword = body.rootPassword ? null : `${randomBytes(24).toString('base64url')}Aa1!`;
    const response = await this.controlPlane.request<UpstreamCreateResult>('POST', '/v1/instances', {
      ...body,
      authMethod: 'password',
      rootPassword: body.rootPassword ?? generatedPassword,
    }, workspaceId);
    const instance = response?.instance;
    const upstreamId = instance?.id ?? instance?._id;
    if (!upstreamId) {
      throw new Error('NairaCloud create response did not contain an instance identifier.');
    }
    const resource = await this.resources.registerManagedInstance(userId, {
      legacyResourceId: upstreamId,
      name: instance?.hostname || body.hostname || upstreamId,
      status: normalizeStatus(instance?.status),
      region: instance?.region ?? body.region ?? null,
      cpu: instance?.plan?.cpu ?? instance?.allocatedCpu ?? instance?.cpu ?? null,
      memoryMb: instance?.plan?.ramMb ?? instance?.allocatedRamMb ?? instance?.ramMb ?? null,
      diskGb: instance?.plan?.storageGb ?? instance?.allocatedStorageGb ?? instance?.storageGb ?? null,
    });
    return {
      ...response,
      instance: { ...instance, deplogramResourceId: resource.id },
      ...(generatedPassword ? { oneTimeCredentials: { rootPassword: generatedPassword } } : {}),
    };
  }

  @Post(':id/actions')
  @HttpCode(202)
  @ApiOperation({ summary: 'Start, stop, or restart a workspace-owned managed instance' })
  async action(@Req() request: Request, @Param('id') id: string, @Body() body: InstanceActionDto) {
    const userId = requireUser(request).id;
    const resource = await this.resources.get(userId, id);
    this.assertManagedInstance(resource);
    const path = `/v1/instances/${encodeURIComponent(resource.legacyResourceId)}/${body.action}`;
    return this.controlPlane.request('POST', path, undefined, await this.resources.workspaceId(userId));
  }

  @Delete(':id')
  @HttpCode(202)
  @ApiOperation({ summary: 'Delete a workspace-owned managed instance' })
  async remove(@Req() request: Request, @Param('id') id: string) {
    const userId = requireUser(request).id;
    const resource = await this.resources.get(userId, id);
    this.assertManagedInstance(resource);
    const result = await this.controlPlane.request(
      'DELETE',
      `/v1/instances/${encodeURIComponent(resource.legacyResourceId)}`,
      undefined,
      await this.resources.workspaceId(userId),
    );
    const resourceState = await this.resources.markManagedInstanceDeleting(userId, id);
    return { ...result, resource: resourceState };
  }

  private assertManagedInstance(resource: { kind: string; provider: string; legacyResourceId: string | null }): asserts resource is { kind: 'instance'; provider: 'nairacloud'; legacyResourceId: string } {
    if (resource.kind !== 'instance' || resource.provider !== 'nairacloud' || !resource.legacyResourceId) {
      throw new NotFoundException('Managed instance not found.');
    }
  }
}

function normalizeStatus(status?: string): 'provisioning' | 'running' | 'stopped' | 'failed' | 'deleting' | 'unknown' {
  switch ((status ?? '').toLowerCase()) {
    case 'running': return 'running';
    case 'stopped': return 'stopped';
    case 'failed':
    case 'error': return 'failed';
    case 'deleting':
    case 'deleted': return 'deleting';
    case 'creating':
    case 'provisioning':
    case 'booting': return 'provisioning';
    default: return 'unknown';
  }
}
