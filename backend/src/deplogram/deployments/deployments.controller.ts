import {
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  NotFoundException,
  Param,
  Post,
  Query,
  Req,
  Res,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import type { Request, Response } from 'express';

import { DatabaseService } from '../database/database.service.js';
import { DeploymentService } from './deployments.service.js';
import {
  ApiTags,
  ApiOperation,
  ApiQuery,
  ApiParam,
  ApiResponse,
  ApiCookieAuth,
} from '@nestjs/swagger';
import {
  DeploymentDto,
  DeploymentLogsDto,
  DeploymentPageDto,
  RollbackResultDto,
} from './dto.js';
import { requireUser } from '../auth/require-auth.js';

/**
 * Deployments: the list, one deployment, its build log, and the actions that
 * create or undo deployments. Scoped to the signed-in user's workspace.
 */
@ApiTags('deployments')
@ApiCookieAuth('deplogram_session')
@Controller('v1/deployments')
export class DeploymentController {
  constructor(
    private readonly deployments: DeploymentService,
    private readonly db: DatabaseService,
  ) {}

  @Get()
  @HttpCode(200)
  @ApiOperation({ summary: 'List deployments with filtering, sorting and paging' })
  @ApiQuery({ name: 'q', type: String, required: false, example: 'storefront' })
  @ApiQuery({ name: 'status', type: [String], required: false, enum: ['running', 'in_progress', 'failed'], example: ['running'] })
  @ApiQuery({ name: 'project', type: [String], required: false, example: ['proj_storefront'] })
  @ApiQuery({ name: 'branch', type: [String], required: false, example: ['main'] })
  @ApiQuery({ name: 'trigger', type: [String], required: false, enum: ['git', 'manual', 'redeploy', 'rollback'], example: ['git'] })
  @ApiQuery({ name: 'sort', type: String, required: false, enum: ['created', '-created', 'duration', '-duration'], example: '-created' })
  @ApiQuery({ name: 'page', type: Number, required: false, example: 1 })
  @ApiQuery({ name: 'pageSize', type: Number, required: false, example: 20 })
  @ApiResponse({ status: 200, description: 'Paged deployment list', type: DeploymentPageDto })
  @ApiResponse({ status: 401, description: 'No signed-in user' })
  async list(@Req() req: Request, @Query() query: Record<string, string | string[] | undefined>) {
    const userId = requireUser(req).id;
    return this.deployments.list(userId, parseListQuery(query));
  }

  @Get(':id')
  @HttpCode(200)
  @ApiOperation({ summary: 'Get one deployment' })
  @ApiParam({ name: 'id', type: String, example: 'dep_live' })
  @ApiResponse({ status: 200, description: 'The deployment', type: DeploymentDto })
  @ApiResponse({ status: 401, description: 'No signed-in user' })
  @ApiResponse({ status: 404, description: 'Deployment not found' })
  async getDeployment(@Req() req: Request, @Param('id') id: string) {
    const userId = requireUser(req).id;
    const deployment = await this.deployments.getDeployment(id, userId);
    if (!deployment) throw new NotFoundException('That deployment does not exist.');
    return deployment;
  }

  @Get(':id/logs')
  @HttpCode(200)
  @ApiOperation({ summary: 'Get the build log for a deployment' })
  @ApiParam({ name: 'id', type: String, example: 'dep_live' })
  @ApiQuery({ name: 'after', type: Number, required: false, example: 0 })
  @ApiResponse({ status: 200, description: 'Build log lines and step states', type: DeploymentLogsDto })
  @ApiResponse({ status: 401, description: 'No signed-in user' })
  @ApiResponse({ status: 404, description: 'Deployment not found' })
  async getLogs(@Req() req: Request, @Param('id') id: string, @Query('after') after?: string) {
    const userId = requireUser(req).id;
    const deployment = await this.deployments.getDeployment(id, userId);
    if (!deployment) throw new NotFoundException('That deployment does not exist.');
    return this.deployments.getLogs(id, Number(after ?? 0), userId);
  }

  @Post(':id/redeploy')
  @HttpCode(201)
  @ApiOperation({ summary: 'Build the same commit again' })
  @ApiParam({ name: 'id', type: String, example: 'dep_live' })
  @ApiResponse({ status: 201, description: 'New deployment (QUEUED)', type: DeploymentDto })
  @ApiResponse({ status: 401, description: 'No signed-in user' })
  @ApiResponse({ status: 404, description: 'Deployment not found' })
  async redeploy(@Req() req: Request, @Param('id') id: string) {
    const userId = requireUser(req).id;
    return this.deployments.redeploy(id, userId);
  }

  @Post(':id/rollback')
  @HttpCode(201)
  @ApiOperation({ summary: 'Roll back to an earlier deployment by creating a new rollback deployment' })
  @ApiParam({ name: 'id', type: String, example: 'dep_old_1' })
  @ApiResponse({ status: 201, description: 'Rollback result', type: RollbackResultDto })
  @ApiResponse({ status: 401, description: 'No signed-in user' })
  @ApiResponse({ status: 404, description: 'Deployment not found' })
  @ApiResponse({ status: 409, description: 'No earlier deployment to roll back to' })
  async rollback(@Req() req: Request, @Param('id') id: string) {
    const userId = requireUser(req).id;
    return this.deployments.rollback(id, userId);
  }

  @Delete(':id')
  @HttpCode(200)
  @ApiOperation({ summary: 'Delete a completed, inactive deployment' })
  @ApiParam({ name: 'id', type: String, example: 'dep_live' })
  @ApiResponse({ status: 200, description: 'Deployment deleted', type: Object })
  @ApiResponse({ status: 401, description: 'No signed-in user' })
  @ApiResponse({ status: 404, description: 'Deployment not found' })
  @ApiResponse({ status: 409, description: 'Deployment is live or in progress' })
  async deleteDeployment(@Req() req: Request, @Param('id') id: string) {
    const userId = requireUser(req).id;
    return this.deployments.deleteDeployment(id, userId);
  }

  @Post('internal/reconcile')
  @HttpCode(200)
  @ApiOperation({ summary: 'Internal: reconcile one pending deployment' })
  async reconcilePending(@Req() req: Request) {
    this.requireInternalKey(req);
    return this.deployments.reconcileNext();
  }

  private requireInternalKey(req: Request): void {
    const expectedKey = process.env.INTERNAL_API_KEY;
    if (!expectedKey || req.get('x-internal-key') !== expectedKey) {
      throw new UnauthorizedException('Missing or invalid internal key');
    }
  }

  /** Internal endpoint called by NairaCloud after a release is activated to
   *  sync platform DNS (custom domains) without waiting for a dashboard poll. */
  @Post('internal/:id/sync-dns')
  @HttpCode(200)
  @ApiOperation({ summary: 'Internal: sync DNS records for a deployment' })
  @ApiParam({ name: 'id', type: String, example: 'dep_live' })
  @ApiResponse({ status: 200, description: 'DNS synced' })
  @ApiResponse({ status: 401, description: 'Missing or invalid internal key' })
  @ApiResponse({ status: 404, description: 'Deployment not found' })
  async syncDeploymentDns(
    @Req() req: Request,
    @Param('id') id: string,
  ) {
    this.requireInternalKey(req);
    const deployment = await this.db.getDeployment(id);
    if (!deployment) throw new NotFoundException('Deployment not found.');
    const project = await this.db.getProject(deployment.projectId);
    if (!project?.workspaceId) throw new NotFoundException('Deployment not found.');
    try {
      return await this.deployments.syncDeploymentDns(id, project.workspaceId);
    } catch (error) {
      console.error(`DNS sync error for ${id}:`, error);
      throw error;
    }
  }
}

export interface DeploymentListQuery {
  q?: string;
  status?: string[];
  project?: string[];
  branch?: string[];
  trigger?: string[];
  sort?: string;
  page?: string;
  pageSize?: string;
}

export function parseListQuery(
  query: Record<string, string | string[] | undefined>,
): {
  q?: string;
  status?: string[];
  project?: string[];
  branch?: string[];
  trigger?: string[];
  sort?: string;
  page: number;
  pageSize: number;
} {
  const many = (value: string | string[] | undefined): string[] => {
    if (typeof value === 'string') return value.split(',').filter(Boolean);
    return Array.isArray(value) ? value : [];
  };
  return {
    q: typeof query.q === 'string' ? query.q : undefined,
    status: many(query.status),
    project: many(query.project),
    branch: many(query.branch),
    trigger: many(query.trigger),
    sort: typeof query.sort === 'string' ? query.sort : undefined,
    page: Number(query.page ?? 1) || 1,
    pageSize: Number(query.pageSize ?? 20) || 20,
  };
}

export interface DeploymentListQuery {
  q?: string;
  status?: string[];
  project?: string[];
  branch?: string[];
  trigger?: string[];
  sort?: string;
  page?: string;
  pageSize?: string;
}
