import { Body, Controller, Delete, Get, Param, Post, Query } from '@nestjs/common';
import { ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser, type AuthenticatedUser } from '@nairacloud/common';
import { ClustersService } from './clusters.service';
import { CreateClusterDto } from './dto/create-cluster.dto';

@ApiTags('Clusters (PaaS)')
@ApiCookieAuth('access-cookie')
@Controller('clusters')
export class ClustersController {
  constructor(private readonly clusters: ClustersService) {}

  //   @Get('apps')
  //   @ApiOperation({ summary: 'List all marketplace apps (PRD v2 §2 Feature A)' })
  //   async listApps() {
  //     return this.clusters.listApps();
  //   }
  //
  //   @Get('apps/:id')
  //   @ApiOperation({ summary: 'Get app details + performance expectations' })
  //   async getApp(@Param('id') id: string) {
  //     return this.clusters.getApp(id);
  //   }
  //
  //   @Get('recommend')
  //   @ApiOperation({
  //     summary:
  //       'Check app/plan fit before provisioning (PRD v2 §3.4 Recommendation Engine)',
  //   })
  //   async recommend(
  //     @Query('appId') appId: string,
  //     @Query('planId') planId: string,
  //   ) {
  //     return this.clusters.recommend(appId, planId);
  //   }

  @Post()
  @ApiOperation({
    summary: 'Create a cluster. Validates recommendation, then queues provisioning (PRD v2 §3.3)',
  })
  async createCluster(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateClusterDto) {
    return this.clusters.createCluster(user.id, dto, { role: user.role, orgId: user.orgId });
  }

  @Get()
  @ApiOperation({ summary: "List the current user's clusters" })
  async listClusters(@CurrentUser() user: AuthenticatedUser) {
    return this.clusters.listClusters(user.id);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get cluster status + logs (WS)' })
  async getCluster(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.clusters.getCluster(user.id, id, user.role);
  }

  @Delete(':id')
  @ApiOperation({ summary: 'Delete a cluster' })
  async deleteCluster(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.clusters.deleteCluster(user.id, id, user.role);
  }

  @Post(':id/start')
  @ApiOperation({ summary: 'Start a stopped cluster' })
  async startCluster(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.clusters.startCluster(user.id, id, user.role);
  }

  @Post(':id/stop')
  @ApiOperation({ summary: 'Stop a running cluster' })
  async stopCluster(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.clusters.stopCluster(user.id, id, user.role);
  }

  @Post(':id/rebuild')
  @ApiOperation({ summary: 'Rebuild a cluster' })
  async rebuildCluster(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto?: { image?: string },
  ) {
    return this.clusters.rebuildCluster(user.id, id, dto?.image, user.role);
  }
}
