import { Body, Controller, Delete, Get, Header, Param, Patch, Post, Query } from '@nestjs/common';
import {
  ApiCookieAuth,
  ApiOperation,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import {
  Audit,
  CurrentUser,
  PaginationQueryDto,
  Roles,
  type AuthenticatedUser,
} from '@nairacloud/common';
import { Type } from 'class-transformer';
import {
  IsArray,
  IsIn,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import {
  AttachDomainDto,
  CreateInstanceDto,
  CreateSiteRouteDto,
  MetricsQueryDto,
  PublishPortDto,
  RebuildInstanceDto,
  SetWebOriginDto,
  UpdateSiteRouteDto,
} from './dto/instance.dto';
import { InstancesService } from './instances.service';
import { UsageService } from '../usage/usage.service';

class ReportActiveUsersDto {
  @ApiProperty({ description: 'Monthly active users of the hosted app', minimum: 0, example: 42 })
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(10_000_000)
  activeUsers!: number;
}

class RankUpResourcesDto {
  @ApiProperty({
    description: 'Total vCPU to bill/allocate (ranks up above plan)',
    minimum: 0.25,
    example: 2,
  })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0.25)
  @Max(64)
  cpu?: number;

  @ApiProperty({ description: 'Total RAM in MB to bill/allocate', minimum: 256, example: 2048 })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(256)
  @Max(262144)
  ramMb?: number;

  @ApiProperty({ description: 'Total storage GB to bill/allocate', minimum: 5, example: 40 })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(5)
  @Max(10_000)
  storageGb?: number;
}

class InstanceActionDto {
  @ApiProperty({ enum: ['START', 'STOP', 'REBOOT', 'REBUILD'], example: 'START' })
  @IsString()
  @IsIn(['START', 'STOP', 'REBOOT', 'REBUILD'])
  action!: string;

  @ApiPropertyOptional({ example: 'ubuntu-24.04' })
  @IsOptional()
  @IsString()
  image?: string;

  @ApiPropertyOptional({
    enum: ['ssh-key', 'password'],
    description: 'Authentication method for rebuild.',
  })
  @IsOptional()
  @IsIn(['ssh-key', 'password'])
  authMethod?: 'ssh-key' | 'password';

  @ApiPropertyOptional({ description: 'Root password for rebuild when authMethod is password.' })
  @IsOptional()
  @IsString()
  rootPassword?: string;

  @ApiPropertyOptional({ description: 'SSH key id for rebuild when authMethod is ssh-key.' })
  @IsOptional()
  @IsString()
  sshKeyId?: string;

  /**
   * App secrets and BYO dependency values (connection strings, API keys),
   * keyed by env var name. Stored encrypted on the instance as `envEnc`.
   */
  @ApiPropertyOptional({
    example: { DATABASE_URL: 'postgres://user:pw@host:5432/db', N8N_PASSWORD: '…' },
  })
  @IsOptional()
  @IsObject()
  env?: Record<string, string>;

  /**
   * Dependency keys NairaCloud should provision instead of BYO
   * (billed monthly at the dependency's managedPriceUsd). e.g. `["postgres"]`.
   */
  @ApiPropertyOptional({ example: ['postgres'] })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  managedServices?: string[];
}

class PatchInstanceDto {
  @ApiPropertyOptional({ example: 'prod-api-01' })
  @IsOptional()
  @IsString()
  @MinLength(3)
  @MaxLength(32)
  hostname?: string;

  @ApiPropertyOptional({ example: false, description: 'Auto-renew subscription on expiry' })
  @IsOptional()
  autoRenew?: boolean;
}

@ApiTags('Instances')
@ApiCookieAuth('access-cookie')
@Controller('instances')
export class InstancesController {
  constructor(
    private readonly instances: InstancesService,
    private readonly usage: UsageService,
  ) {}

  @Post()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Audit({ action: 'instance.create', resource: 'Instance' })
  @ApiOperation({
    summary: 'Create an instance. Paid plans try wallet deduction; otherwise checkout.',
  })
  create(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateInstanceDto) {
    return this.instances.create(user.id, user.orgId, dto);
  }

  @Get()
  list(@CurrentUser() user: AuthenticatedUser, @Query() q: PaginationQueryDto) {
    return this.instances.list(user.id, q.page, q.limit);
  }

  @Get('health')
  @ApiOperation({ summary: 'Fleet health: instance + nested service status for the account' })
  fleetHealth(@CurrentUser() user: AuthenticatedUser) {
    return this.instances.fleetHealth(user.id);
  }

  @Get('hostname/:hostname/available')
  @ApiOperation({
    summary: 'Check whether an instance hostname is free (deploy wizard live check)',
  })
  hostnameAvailable(@Param('hostname') hostname: string) {
    return this.instances.checkHostnameAvailable(hostname);
  }

  @Get(':id')
  get(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.instances.get(user.id, id, user.role, {
      revealSecrets: user.authMethod !== 'agent_key',
    });
  }

  @Get(':id/health')
  @ApiOperation({ summary: 'Live health of one instance and its nested Docker services' })
  health(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.instances.health(user.id, id, user.role);
  }

  //   @Delete(':id/app')
  //   @Throttle({ default: { limit: 10, ttl: 60_000 } })
  //   @Audit({ action: 'instance.uninstall_app', resource: 'Instance' })
  //   @ApiOperation({
  //     summary: 'Remove the marketplace app and return an empty cluster on the same plan',
  //     description:
  //       'Keeps the cluster (compute + main site hostname.nairacloud.xyz). Removes the short-id app URL. Upgrade the plan separately if you need a larger box.',
  //   })
  //   uninstallApp(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
  //     return this.instances.uninstallApp(user.id, id, user.role);
  //   }

  @Post(':id/upgrade-plan')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Audit({ action: 'instance.upgrade_plan', resource: 'Instance' })
  @ApiOperation({
    summary: 'Upgrade the cluster to a larger plan',
    description: 'Charges the wallet for any price difference. Downgrades are not supported here.',
  })
  upgradePlan(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() body: { planId: string },
  ) {
    return this.instances.upgradePlan(user.id, id, String(body?.planId ?? ''), user.role);
  }

  @Post(':id/active-users')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @Audit({ action: 'instance.report_active_users', resource: 'Instance' })
  @ApiOperation({
    summary: 'Report monthly active users for metered billing',
    description:
      'Stores the MAU count used on the next renewal quote. Call from the dashboard or with an API key from the hosted app.',
  })
  reportActiveUsers(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: ReportActiveUsersDto,
  ) {
    return this.usage.reportActiveUsers(user.id, id, dto.activeUsers);
  }

  @Post(':id/resources')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @Audit({ action: 'instance.rank_up_resources', resource: 'Instance' })
  @ApiOperation({
    summary: 'Rank up billed CPU / RAM / storage above the plan',
    description:
      'Stay on the base plan (e.g. 1 vCPU / 1 GB) and raise allocated size. The next renewal charges plan base + per-extra unit rates for anything above the plan.',
  })
  rankUpResources(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: RankUpResourcesDto,
  ) {
    return this.usage.rankUpResources(user.id, id, dto);
  }

  @Post(':id/pay-as-you-go')
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Audit({ action: 'instance.pay_as_you_go', resource: 'Instance' })
  @ApiOperation({
    summary: 'Enable or disable pay-as-you-go on a paid plan instance',
    description:
      'When enabled, the platform may autoscale CPU/RAM and renewals charge plan base plus .env NGN rates for peak CPU, RAM, and egress above the plan. Disabled = flat plan price only.',
  })
  setPayAsYouGo(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() body: { enabled?: boolean },
  ) {
    return this.usage.setPayAsYouGo(user.id, id, Boolean(body?.enabled));
  }

  @Post(':id/action')
  @Audit({ action: 'instance.action', resource: 'Instance' })
  @ApiOperation({ summary: 'Execute a power action: START | STOP | REBOOT | REBUILD' })
  action(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: InstanceActionDto,
  ) {
    const image = dto.action === 'REBUILD' ? (dto.image ?? 'ubuntu-24.04') : undefined;
    return this.instances.action(
      user.id,
      id,
      dto.action as 'START' | 'STOP' | 'REBOOT' | 'REBUILD',
      user.role,
      image,
      dto.authMethod,
      dto.rootPassword,
      dto.sshKeyId,
      dto.env,
      dto.managedServices,
    );
  }

  @Patch(':id')
  @Audit({ action: 'instance.update', resource: 'Instance' })
  @ApiOperation({ summary: 'Update instance metadata: hostname, autoRenew' })
  patch(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: PatchInstanceDto,
  ) {
    return this.instances.patch(user.id, id, dto, user.role);
  }

  @Post(':id/start')
  @Audit({ action: 'instance.start', resource: 'Instance' })
  start(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.instances.start(user.id, id, user.role);
  }

  @Post(':id/stop')
  @Audit({ action: 'instance.stop', resource: 'Instance' })
  stop(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.instances.stop(user.id, id, user.role);
  }

  @Post(':id/restart')
  @Audit({ action: 'instance.restart', resource: 'Instance' })
  restart(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.instances.restart(user.id, id, user.role);
  }

  @Post(':id/ports')
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Audit({ action: 'instance.port.publish', resource: 'Instance' })
  @ApiOperation({
    summary: 'Publish a container port on the node public IP (platform allocates a high host port)',
  })
  publishPort(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: PublishPortDto,
  ) {
    return this.instances.publishPort(user.id, id, dto, user.role);
  }

  @Delete(':id/ports/:hostPort')
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Audit({ action: 'instance.port.unpublish', resource: 'Instance' })
  @ApiOperation({ summary: 'Remove a previously published service port (not SSH)' })
  unpublishPort(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Param('hostPort') hostPort: string,
  ) {
    return this.instances.unpublishPort(user.id, id, Number(hostPort), user.role);
  }

  @Post(':id/domains')
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Audit({ action: 'instance.domain.attach', resource: 'Instance' })
  @ApiOperation({ summary: 'Attach a custom hostname (DNS A/AAAA must point at the node IP)' })
  attachDomain(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: AttachDomainDto,
  ) {
    return this.instances.attachDomain(user.id, id, dto.domain, user.role, dto.routeLabel ?? 'web');
  }

  @Delete(':id/domains/:domain')
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Audit({ action: 'instance.domain.detach', resource: 'Instance' })
  @ApiOperation({ summary: 'Remove a previously attached custom hostname' })
  detachDomain(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Param('domain') domain: string,
  ) {
    return this.instances.detachDomain(user.id, id, domain, user.role);
  }

  @Post(':id/routes')
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Audit({ action: 'instance.route.create', resource: 'Instance' })
  @ApiOperation({
    summary:
      'Add an HTTP site on this instance (hostname.nairacloud.xyz for web, label-hostname.nairacloud.xyz otherwise → originPort)',
  })
  createRoute(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: CreateSiteRouteDto,
  ) {
    return this.instances.createRoute(user.id, id, dto.label, dto.originPort, user.role);
  }

  @Patch(':id/routes/:label')
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Audit({ action: 'instance.route.update', resource: 'Instance' })
  @ApiOperation({ summary: 'Change the in-guest origin port for a site' })
  updateRoute(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Param('label') label: string,
    @Body() dto: UpdateSiteRouteDto,
  ) {
    return this.instances.updateRoute(user.id, id, label, dto.originPort, user.role);
  }

  @Delete(':id/routes/:label')
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Audit({ action: 'instance.route.delete', resource: 'Instance' })
  @ApiOperation({ summary: 'Remove a site (instance must keep at least one)' })
  deleteRoute(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Param('label') label: string,
  ) {
    return this.instances.deleteRoute(user.id, id, label, user.role);
  }

  @Patch(':id/web-origin')
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Audit({ action: 'instance.web.origin', resource: 'Instance' })
  @ApiOperation({
    summary: 'Set origin port for the default web site (alias of PATCH .../routes/web)',
  })
  setWebOrigin(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: SetWebOriginDto,
  ) {
    return this.instances.setWebOrigin(user.id, id, dto.originPort, user.role);
  }

  @Post(':id/rebuild')
  @Audit({ action: 'instance.rebuild', resource: 'Instance' })
  rebuild(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: RebuildInstanceDto,
  ) {
    return this.instances.rebuild(
      user.id,
      id,
      dto.image,
      user.role,
      dto.authMethod,
      dto.rootPassword,
      dto.sshKeyId,
      dto.env,
      dto.managedServices,
    );
  }

  /**
   * Manual payment verification. When Paystack webhook is delayed/lost, the user
   * can click "Payment verified" on the dashboard to trigger re-verification.
   * If the payment is confirmed, provisioning starts immediately.
   */
  @Post(':id/verify-payment')
  @Audit({ action: 'instance.verify_payment', resource: 'Instance' })
  async verifyPayment(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.instances.verifyPayment(user.id, id, user.role);
  }

  /**
   * Poll payment status while instance is CREATING. Frontend calls this
   * every 5s until the instance is provisioned or payment fails.
   */
  @Get(':id/payment-status')
  @Audit({ action: 'instance.payment_status', resource: 'Instance' })
  async paymentStatus(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.instances.paymentStatus(user.id, id, user.role);
  }

  @Delete(':id')
  @Audit({ action: 'instance.delete', resource: 'Instance' })
  remove(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.instances.remove(user.id, id, user.role);
  }

  @Get(':id/metrics')
  @Header('Cache-Control', 'public, max-age=5, stale-while-revalidate=15')
  metrics(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Query() q: MetricsQueryDto,
  ) {
    return this.instances.metrics(user.id, id, q.range ?? '1h', user.role);
  }

  @Get(':id/console-token')
  @ApiOperation({ summary: 'Short-lived token for the WS console session' })
  consoleToken(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.instances.consoleToken(user.id, id, user.role);
  }

  @Post(':id/recovery/start')
  @Audit({ action: 'instance.recovery_start', resource: 'Instance' })
  @ApiOperation({
    summary:
      'Start cluster password recovery. An OTP is sent to the owner email. A cluster-knowledge question must also be answered.',
  })
  async recoveryStart(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: { email?: string; answer?: string },
  ) {
    return this.instances.startRecovery(user.id, id, dto.email, dto.answer);
  }

  @Post(':id/recovery/verify')
  @Audit({ action: 'instance.recovery_verify', resource: 'Instance' })
  @ApiOperation({ summary: 'Verify OTP and cluster answer, then set a new root password' })
  async recoveryVerify(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: { otp: string; answer: string },
  ) {
    return this.instances.verifyRecovery(user.id, id, dto.otp, dto.answer);
  }

  @Post('password-reset-all')
  @Roles('ADMIN')
  @Audit({ action: 'instance.password_reset_all', resource: 'Instance' })
  @ApiOperation({
    summary:
      'Initiate mass password reset for all instances. Sends an email OTP to each instance owner; owners verify via the per-instance recovery/verify endpoint.',
  })
  passwordResetAll(@CurrentUser() user: AuthenticatedUser) {
    return this.instances.initiateMassPasswordReset(user.id);
  }

  @Post('restart-all')
  @Roles('ADMIN')
  @Audit({ action: 'instance.restart_all', resource: 'Instance' })
  @ApiOperation({ summary: 'Restart all instances (cluster restart).' })
  restartAll(@CurrentUser() user: AuthenticatedUser) {
    return this.instances.restartAllInstances(user.id);
  }
}
