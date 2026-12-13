import {
  BadGatewayException, Body, ConflictException, Controller, Delete, Get, HttpCode, Injectable, NotFoundException, Param, Post, Query, Req,
} from '@nestjs/common';
import type { Request } from 'express';
import { randomBytes } from 'node:crypto';
import { Type } from 'class-transformer';
import {
  IsArray, IsInt, IsIn, IsObject, IsOptional, IsString, Matches,
  Max, MaxLength, Min, MinLength,
} from 'class-validator';
import {
  ApiOperation, ApiParam, ApiQuery, ApiResponse,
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
  /** Deplogram's workspace-scoped resource ID, used by customer-facing routes. */
  deplogramResourceId?: string;
  hostname?: string;
  image?: string;
  status?: string;
  region?: string;
  plan?: { cpu?: number; ramMb?: number; storageGb?: number };
  cpu?: number;
  ramMb?: number;
  storageGb?: number;
  allocatedCpu?: number;
  allocatedRamMb?: number;
  allocatedStorageGb?: number;
}

type UpstreamCreateResult = {
  instance?: UpstreamInstance;
  credentials?: { username: string; password: string };
  billing?: { principal: string; mode: string };
}

@Injectable()
@Controller('v1/infrastructure/instances')
export class InfrastructureInstancesController {
  constructor(
    private readonly db: DatabaseService,
    private readonly controlPlane: NairaCloudControlPlaneClient,
  ) {}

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
      const instance = await this.controlPlane.getInstance(resource.legacyResourceId!, workspace.id);
      return { ...instance, deplogramResourceId: resource.id };
    }));
    return {
      items,
      meta: { page: Number(query.page) || 1, limit: Number(query.limit) || 20, total: resources.length },
    };
  }

  @Get('plans')
  @HttpCode(200)
  @ApiOperation({ summary: 'List compute plans available to the current workspace' })
  async plans(@Req() request: Request) {
    const userId = requireUser(request).id;
    const workspace = await this.db.currentWorkspace(userId);
    const plans = await this.controlPlane.listPlans(workspace.id);
    return plans.map((plan) => ({ ...plan, _id: plan.id }));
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
    const instance = await this.controlPlane.getInstance(resource.legacyResourceId, workspace.id);
    return { ...instance, deplogramResourceId: resource.id };
  }

  @Post()
  @HttpCode(201)
  @ApiOperation({ summary: 'Provision an instance under the Deplogram workspace service principal' })
  async create(@Req() request: Request, @Body() body: CreateManagedInstanceDto) {
    const userId = requireUser(request).id;
    const workspace = await this.db.currentWorkspace(userId);
    const generatedPassword = body.rootPassword ? null : `${randomBytes(24).toString('base64url')}Aa1!`;
    let response: UpstreamCreateResult;
    try {
      response = await this.controlPlane.createInstance({
        planId: body.planId,
        image: body.image,
        imageType: body.imageType,
        hostname: body.hostname,
        region: body.region,
        env: body.env,
        managedServices: body.managedServices,
        authMethod: 'password',
        rootPassword: body.rootPassword ?? generatedPassword ?? undefined,
      }, workspace.id);
    } catch (err: any) {
      console.error('Create managed instance failed:', err);
      throw new BadGatewayException('The infrastructure service could not provision this instance.');
    }
    const instance = response?.instance;
    const upstreamId = instance?.id ?? instance?._id;
    if (!upstreamId) {
      throw new Error('NairaCloud create response did not contain an instance identifier.');
    }
    const resource = await this.db.createInfrastructureResource({
      workspaceId: workspace.id,
      kind: 'instance',
      name: instance?.hostname || body.hostname || upstreamId,
      status: normalizeStatus(instance?.status),
      provider: 'nairacloud',
      region: instance?.region ?? body.region ?? null,
      legacyResourceId: upstreamId,
      cpu: instance?.plan?.cpu ?? instance?.allocatedCpu ?? instance?.cpu ?? null,
      memoryMb: instance?.plan?.ramMb ?? instance?.allocatedRamMb ?? instance?.ramMb ?? null,
      diskGb: instance?.plan?.storageGb ?? instance?.allocatedStorageGb ?? instance?.storageGb ?? null,
    });
    return {
      ...response,
      instance: { ...instance, deplogramResourceId: resource.id },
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
    return this.controlPlane.actionInstance(resource.legacyResourceId, body.action, workspace.id);
  }

  @Delete(':id')
  @HttpCode(202)
  @ApiOperation({ summary: 'Delete a workspace-owned managed instance' })
  async remove(@Req() request: Request, @Param('id') id: string) {
    const userId = requireUser(request).id;
    const workspace = await this.db.currentWorkspace(userId);
    const resource = await this.db.getInfrastructureResource(workspace.id, id);
    this.assertManagedInstance(resource);
    const [file, pending, upload, artifacts] = await Promise.all([
      this.db.getCollection('storage_items').findOne({ storageInstanceId: resource.legacyResourceId }),
      this.db.getCollection('storage_object_gc').findOne({ workspaceId: workspace.id, storageInstanceId: resource.legacyResourceId }),
      this.db.getCollection('storage_links').findOne({ storageInstanceId: resource.legacyResourceId, expiresAt: { $gt: new Date().toISOString() } }),
      this.controlPlane.getArtifactStorage(workspace.id),
    ]);
    if (file || pending || upload || artifacts?.bytes !== 0) {
      throw new ConflictException('This cluster has retained files or the workspace has retained build artifacts.');
    }
    const result = await this.controlPlane.deleteInstance(resource.legacyResourceId, workspace.id);
    const updated = await this.db.updateInfrastructureResourceStatus(workspace.id, id, 'deleting');
    if (!updated) throw new NotFoundException('Managed instance not found.');
    return { result, resource: updated };
  }

  private assertManagedInstance(resource: InfrastructureResource | undefined): asserts resource is InfrastructureResource & { kind: 'instance'; provider: 'nairacloud'; legacyResourceId: string } {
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
