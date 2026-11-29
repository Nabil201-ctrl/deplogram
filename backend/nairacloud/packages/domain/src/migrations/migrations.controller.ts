import { Body, Controller, Delete, Get, Param, Post, Query } from '@nestjs/common';
import { Audit, CurrentUser, type AuthenticatedUser } from '@nairacloud/common';
import { MigrationsService } from './migrations.service';
import {
  ApproveMigrationDto,
  AssessMigrationDto,
  CreateMigrationDto,
  CutoverMigrationDto,
  MigrationHostKeyConfirmDto,
  MigrationLogQueryDto,
  VerifyMigrationDto,
} from './dto/migration.dto';

@Controller('migrations')
export class MigrationsController {
  constructor(private readonly migrations: MigrationsService) {}

  @Post()
  @Audit({ action: 'migration.create', resource: 'Migration' })
  create(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateMigrationDto) {
    return this.migrations.create(user.id, dto);
  }

  @Get()
  @Audit({ action: 'migration.list', resource: 'Migration' })
  list(@CurrentUser() user: AuthenticatedUser) {
    return this.migrations.list(user.id, user);
  }

  @Get(':id')
  @Audit({ action: 'migration.get', resource: 'Migration' })
  get(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.migrations.get(user.id, id, user);
  }

  @Get(':id/manifest')
  @Audit({ action: 'migration.manifest', resource: 'Migration' })
  manifest(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.migrations.getManifest(user.id, id, user);
  }

  @Post(':id/confirm-host-key')
  @Audit({ action: 'migration.confirm-host-key', resource: 'Migration' })
  confirmHostKey(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: MigrationHostKeyConfirmDto,
  ) {
    return this.migrations.confirmHostKey(user.id, id, user, dto);
  }

  @Post(':id/discover')
  @Audit({ action: 'migration.discover', resource: 'Migration' })
  discover(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.migrations.discover(user.id, id, user);
  }

  @Post(':id/assess')
  @Audit({ action: 'migration.assess', resource: 'Migration' })
  assess(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: AssessMigrationDto,
  ) {
    return this.migrations.assess(user.id, id, user, dto.destinationInstanceId);
  }

  @Post(':id/approve')
  @Audit({ action: 'migration.approve', resource: 'Migration' })
  approve(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: ApproveMigrationDto,
  ) {
    return this.migrations.approve(user.id, id, user, dto);
  }

  @Post(':id/execute')
  @Audit({ action: 'migration.execute', resource: 'Migration' })
  execute(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.migrations.execute(user.id, id, user);
  }

  @Post(':id/resume')
  @Audit({ action: 'migration.resume', resource: 'Migration' })
  resume(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.migrations.resume(user.id, id, user);
  }

  @Post(':id/verify')
  @Audit({ action: 'migration.verify', resource: 'Migration' })
  verify(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: VerifyMigrationDto,
  ) {
    return this.migrations.verify(user.id, id, user, dto);
  }

  @Post(':id/cutover')
  @Audit({ action: 'migration.cutover', resource: 'Migration' })
  cutover(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: CutoverMigrationDto,
  ) {
    return this.migrations.cutover(user.id, id, user, dto);
  }

  @Get(':id/logs')
  @Audit({ action: 'migration.logs', resource: 'Migration' })
  logs(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Query() query: MigrationLogQueryDto,
  ) {
    return this.migrations.logs(user.id, id, user, query.limit);
  }

  @Delete(':id')
  @Audit({ action: 'migration.delete', resource: 'Migration' })
  remove(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.migrations.remove(user.id, id, user);
  }
}
