import {
  ConflictException,
  Controller,
  Get,
  HttpCode,
  Inject,
  Post,
  Req,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { Request } from 'express';

import { DatabaseService } from '../database/database.service.js';
import type { Workspace } from '../types.js';
import type { InfrastructureResource } from '../database/database.js';
import { ApiTags, ApiOperation, ApiResponse, ApiCookieAuth } from '@nestjs/swagger';
import { WorkspaceDto } from './dto.js';
import { requireUser } from '../auth/require-auth.js';
import { FreeTierAllocationService } from '../infrastructure/free-tier-allocation.service.js';
import { NairaCloudControlPlaneClient } from '../infrastructure/nairacloud-control-plane.client.js';

/** The workspace the signed-in user belongs to. */
@ApiTags('workspace')
@ApiCookieAuth('deplogram_session')
@Controller('v1/workspace')
export class WorkspaceController {
  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    private readonly freeTier: FreeTierAllocationService,
    private readonly controlPlane: NairaCloudControlPlaneClient,
  ) {}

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

    // Compute availability is owned by the NairaCloud control plane, not by
    // local placeholder rows. Delegate allocation so the workspace gets a real
    // provider-backed `instance` resource that deployments can target.
    const status = await this.controlPlane.status();
    if (!status.reachable) {
      throw new ServiceUnavailableException('The compute control plane is unreachable right now.');
    }
    if (!status.computeAvailable) {
      throw new ConflictException('No compute available to provision a cluster');
    }

    const allocation = await this.freeTier.allocate(user.id, `${workspace.name} cluster`);
    return { cluster: allocation.resource, hasCompute: true };
  }
}
