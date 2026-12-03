import { Controller, Get, HttpCode, Inject, Req } from '@nestjs/common';
import type { Request } from 'express';

import { UsageService } from './usage.service.js';
import type { Usage } from '../types.js';
import {
  ApiTags,
  ApiOperation,
  ApiResponse,
  ApiCookieAuth,
} from '@nestjs/swagger';
import { UsageDto } from './dto.js';
import { requireUser } from '../auth/require-auth.js';
import { DatabaseService } from '../database/database.service.js';
import { NairaCloudControlPlaneClient } from '../infrastructure/nairacloud-control-plane.client.js';

@ApiTags('usage')
@ApiCookieAuth('deplogram_session')
@Controller('v1/usage')
export class UsageController {
  constructor(
    @Inject(UsageService) private readonly usage: UsageService,
    private readonly db: DatabaseService,
    private readonly controlPlane: NairaCloudControlPlaneClient,
  ) {}

  @Get()
  @HttpCode(200)
  @ApiOperation({ summary: 'Get plan usage and limits for the current period' })
  @ApiResponse({ status: 200, description: 'Usage data', type: UsageDto })
  @ApiResponse({ status: 401, description: 'No signed-in user' })
  async current(@Req() req: Request): Promise<Usage> {
    const userId = requireUser(req).id;
    return this.usage.current(userId);
  }

  @Get('infrastructure')
  @HttpCode(200)
  @ApiOperation({ summary: 'Reconcile compute usage and wholesale infrastructure charges for the current workspace' })
  @ApiResponse({ status: 200, description: 'Workspace-scoped infrastructure usage snapshot' })
  async infrastructure(@Req() req: Request) {
    const userId = requireUser(req).id;
    const workspace = await this.db.currentWorkspace(userId);
    const resources = await this.db.listInfrastructureResources(workspace.id, 'instance');
    let snapshot;
    try {
      snapshot = await this.controlPlane.reconcileWorkspaceUsage(workspace.id);
    } catch {
      snapshot = {
        period: { start: new Date().toISOString(), asOf: new Date().toISOString() },
        totals: { instances: 0, running: 0, samples: 0, estimatedMonthlyNgn: 0 },
        items: [],
      };
    }
    // Keep provider wholesale rates, billing-principal identifiers, and raw
    // provider instance IDs private. Expose only Deplogram resource IDs.
    const resourceIdByProviderId = new Map(
      resources
        .filter((resource) => resource.provider === 'nairacloud' && resource.legacyResourceId)
        .map((resource) => [resource.legacyResourceId!, resource.id]),
    );
    const items = snapshot.items.flatMap((item) => {
      const instanceId = resourceIdByProviderId.get(item.instanceId);
      return instanceId ? [{
        instanceId,
        status: item.status,
        plan: item.plan,
        usage: item.usage,
      }] : [];
    });
    return {
      period: snapshot.period,
      totals: {
        instances: items.length,
        running: items.filter((item) => item.status === 'RUNNING').length,
        samples: items.reduce((total, item) => total + item.usage.samples, 0),
      },
      items,
    };
  }
}
