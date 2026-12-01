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
    const snapshot = await this.controlPlane.reconcileWorkspaceUsage(workspace.id);
    // Keep provider wholesale rates and billing-principal identifiers private.
    // The customer usage surface receives resource telemetry only.
    return {
      period: snapshot.period,
      totals: {
        instances: snapshot.totals.instances,
        running: snapshot.totals.running,
        samples: snapshot.totals.samples,
      },
      items: snapshot.items.map((item) => ({
        instanceId: item.instanceId,
        status: item.status,
        plan: item.plan,
        usage: item.usage,
      })),
    };
  }
}
