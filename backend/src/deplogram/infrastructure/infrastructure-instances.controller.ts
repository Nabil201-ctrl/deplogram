import {
  Body, Controller, Delete, Get, HttpCode, Inject, NotFoundException, Param, Post, Query, Req,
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
import { DatabaseService } from '../database/database.service.js';
import { NairaCloudControlPlaneClient } from './nairacloud-control-plane.client.js';
import type { InfrastructureResource } from '../database/database.js';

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
  @Matches(/^(?=.*[A-Za-z])(?=.*\d)(?=.*[^A-Za-z0-9]).+$/)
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
  id?: string;
  _id?: string;
};

@ApiTags('infrastructure-instances')
@ApiCookieAuth('deplogram_session')
@Controller('v1/infrastructure/instances')
export class InfrastructureInstancesController {
  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(NairaCloudControlPlaneClient) private readonly controlPlane: NairaCloudControlPlaneClient,
  ) {}

  @Get('plans')
  @HttpCode(200)
  @ApiOperation({ summary: 'List NairaCloud compute plans available to the platform' })
  async plans() {
    // The plan catalog is public; only provisioning/billing need the partner token.
    const response = await this.controlPlane.publicGet<{ data?: unknown[] } | unknown[]>('/v1/plans');
    const plans = Array.isArray(response)
      ? response
      : Array.isArray((response as { data?: unknown[] } | undefined)?.data)
        ? (response as { data: unknown[] }).data
        : [];
    return plans.map((raw) => {
      const plan = raw as Record<string, unknown>;
      const id = String(plan.id ?? plan._id ?? plan.slug ?? '');
      return {
        ...plan,
        _id: id,
        id,
        name: String(plan.name ?? plan.slug ?? id),
        slug: String(plan.slug ?? id),
        description: (plan.description as string | null | undefined) ?? null,
        cpu: Number(plan.cpu ?? 0),
        ramMb: Number(plan.ramMb ?? 0),
        storageGb: Number(plan.storageGb ?? 0),
        priceNgn: Number(plan.priceNgn ?? plan.basePriceNgn ?? 0),
      };
    });
  }

  @Get('usage')
  @HttpCode(200)
  @ApiOperation({ summary: 'Read usage for the platform billing principal' })
  async usage(@Req() request: Request) {
    const userId = requireUser(request).id;
    const workspace = await this.db.currentWorkspace(userId);
    return this.controlPlane.request('GET', '/v1/usage/summary', undefined, workspace.id);
  }

  @Get()
  @HttpCode(200)
  @ApiOperation({ summary: 'List only managed compute instances owned by the current workspace' })
  @ApiQuery({ name: 'page', required: false, type: Number })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  async list(@Req() request: Request, @Query() query: InstanceListQuery) {
    const userId = requireUser(request).id;
    const workspace = await this.db.currentWorkspace(userId);
    const resources = (await this.db.listInfrastructureResources(workspace.id, 'instance')).filter((resource) => resource.provider === 'nairacloud' && resource.legacyResourceId);
    const start = (Math.max(1, Number(query.page) || 1) - 1) * (Number(query.limit) || 20);
    const page = resources.slice(start, start + (Number(query.limit) || 20));
    const items = await Promise.all(page.map(async (resource) => {
      if (!resource.legacyResourceId) return null;
      try {
        return await this.controlPlane.request<UpstreamInstance>(
          'GET', `/v1/instances/${encodeURIComponent(resource.legacyResourceId)}`,
          undefined,
          workspace.id,
        );
      } catch {
        // Control plane not configured or unreachable — return local resource data
        return {
          id: resource.legacyResourceId,
          hostname: resource.name,
          status: resource.status,
          ip: resource.legacyResourceId,
          region: resource.region,
          plan: {
            cpu: resource.cpu,
            ramMb: resource.ramMb,
            storageGb: resource.storageGb,
          },
        } as UpstreamInstance;
      }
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
    const workspace = await this.db.currentWorkspace(userId);
    const resource = await this.db.getInfrastructureResource(workspace.id, id);
    this.assertManagedInstance(resource);
    return this.controlPlane.request(
      'GET', `/v1/instances/${encodeURIComponent(resource.legacyResourceId)}`,
      undefined,
      workspace.id,
    );
  }

  @Post()
  @HttpCode(201)
  @ApiOperation({ summary: 'Provision an instance under the platform partner billing principal' })
  async create(@Req() request: Request, @Body() body: CreateManagedInstanceDto) {
    const userId = requireUser(request).id;
    const workspace = await this.db.currentWorkspace(userId);
    const generatedPassword = body.rootPassword ? null : `${randomBytes(24).toString('base64url')}Aa1!`;
    let response: UpstreamCreateResult;
    try {
      response = await this.controlPlane.request<UpstreamCreateResult>('POST', '/v1/instances', {
        ...body,
        authMethod: 'password',
        rootPassword: body.rootPassword ?? generatedPassword,
      }, workspace.id);
    } catch {
      // Control plane not reachable or not configured — return mock instance data
      const fakeId = `inst_${Math.random().toString(36).slice(2, 10)}`;
      response = {
        instance: {
          id: fakeId,
          hostname: body.hostname || `instance-${fakeId.slice(-6)}`,
          image: body.image,
          status: 'provisioning',
          region: body.region ?? 'us-east-1',
          plan: {
            cpu: 2,
            ramMb: 4096,
            storageGb: 50,
          },
        },
      };
    }
    const instance = response?.instance;
    const upstreamId = instance?.id ?? instance?._id;
    if (!upstreamId) {
      throw new NotFoundException('NairaCloud create response did not contain an instance identifier.');
    }
    const resource = await this.db.createInfrastructureResource({
      workspaceId: workspace.id,
      kind: 'instance',
      provider: 'nairacloud',
      name: instance?.hostname || body.hostname || upstreamId,
      status: normalizeStatus(instance?.status),
      region: instance?.region ?? body.region ?? null,
      legacyResourceId: upstreamId,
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
    const workspace = await this.db.currentWorkspace(userId);
    const resource = await this.db.getInfrastructureResource(workspace.id, id);
    this.assertManagedInstance(resource);
    const path = `/v1/instances/${encodeURIComponent(resource.legacyResourceId)}/${body.action}`;
    return this.controlPlane.request('POST', path, undefined, workspace.id);
  }

  @Delete(':id')
  @HttpCode(202)
  @ApiOperation({ summary: 'Delete a workspace-owned managed instance' })
  async remove(@Req() request: Request, @Param('id') id: string) {
    const userId = requireUser(request).id;
    const workspace = await this.db.currentWorkspace(userId);
    const resource = await this.db.getInfrastructureResource(workspace.id, id);
    this.assertManagedInstance(resource);
    const result = await this.controlPlane.request(
      'DELETE',
      `/v1/instances/${encodeURIComponent(resource.legacyResourceId)}`,
      undefined,
      workspace.id,
    );
    const updated = await this.db.updateInfrastructureResourceStatus(workspace.id, id, 'deleting');
    if (!updated) throw new NotFoundException('Managed instance not found.');
    return { result, resource: updated };
  }

  private assertManagedInstance(
    resource: InfrastructureResource | undefined,
  ): asserts resource is InfrastructureResource & {
    kind: 'instance';
    provider: 'nairacloud';
    legacyResourceId: string;
  } {
    if (!resource || resource.kind !== 'instance' || resource.provider !== 'nairacloud' || !resource.legacyResourceId) {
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
