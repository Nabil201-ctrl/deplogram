import {
  Controller,
  Get,
  HttpCode,
  Inject,
  Post,
  Body,
  Req,
  UnauthorizedException,
} from '@nestjs/common';
import type { Request } from 'express';

import { DatabaseService } from '../database/database.service.js';
import type { Workspace } from '../types.js';
import type { InfrastructureResource, InfrastructureResourceKind, InfrastructureResourceStatus } from '../database/database.js';
import { ApiTags, ApiOperation, ApiResponse, ApiCookieAuth } from '@nestjs/swagger';
import { WorkspaceDto } from './dto.js';
import { requireUser } from '../auth/require-auth.js';

/** The workspace the signed-in user belongs to. */
@ApiTags('workspace')
@ApiCookieAuth('deplogram_session')
@Controller('v1/workspace')
export class WorkspaceController {
  constructor(@Inject(DatabaseService) private readonly db: DatabaseService) {}

  @Get()
  @HttpCode(200)
  @ApiOperation({ summary: 'Get the current workspace' })
  @ApiResponse({ status: 200, description: 'Workspace', type: WorkspaceDto })
  @ApiResponse({ status: 401, description: 'No signed-in user' })
  async current(@Req() req: Request): Promise<Workspace> {
    const user = requireUser(req);
    const workspace = await this.db.currentWorkspace(user.id);
    // Legacy persisted workspace rows may predate the workspace plan/kind
    // fields. Preserve explicit values but provide safe defaults for existing
    // personal workspaces so the API matches WorkspaceDto and the frontend.
    return {
      ...workspace,
      kind: workspace.kind ?? 'personal',
      plan: workspace.plan ?? 'free',
    };
  }

  /** Provision a cluster for the workspace when compute (a running node) is available. */
  @Post('provision-cluster')
  @HttpCode(200)
  @ApiOperation({ summary: 'Provision a cluster for the workspace if compute is available' })
  @ApiResponse({ status: 200, description: 'Cluster provisioned or already exists', type: Object })
  @ApiResponse({ status: 409, description: 'No compute available' })
  @ApiResponse({ status: 401, description: 'No signed-in user' })
  async provisionCluster(@Req() req: Request): Promise<{ cluster: InfrastructureResource | null; hasCompute: boolean }> {
    const user = requireUser(req);
    const workspace = await this.db.currentWorkspace(user.id);

    // Check if a cluster already exists for this workspace
    const existing = (await this.db.listInfrastructureResources(workspace.id, 'cluster')).find(
      (r) => r.status === 'running' || r.status === 'provisioning',
    );
    if (existing) {
      return { cluster: existing, hasCompute: true };
    }

    // Check if any compute node is running system-wide
    const hasCompute = await this.db.hasRunningNodes();
    if (!hasCompute) {
      throw new UnauthorizedException('No compute available to provision a cluster');
    }

    // Provision a cluster for the workspace
    const cluster = await this.db.createInfrastructureResource({
      workspaceId: workspace.id,
      kind: 'cluster',
      name: `${workspace.name} cluster`,
      status: 'provisioning',
      provider: 'manual',
      region: null,
      legacyResourceId: null,
      cpu: null,
      memoryMb: null,
      diskGb: null,
    });

    return { cluster, hasCompute: true };
  }
}
