import { Body, Controller, Delete, Get, Header, Param, Post, StreamableFile } from '@nestjs/common';
import { Audit, CurrentUser, rawResponse, type AuthenticatedUser } from '@nairacloud/common';
import { BackupsService } from './backups.service';

@Controller('instances/:instanceId/backups')
export class BackupsController {
  constructor(private readonly backups: BackupsService) {}

  @Post()
  @Audit({ action: 'instance.backup.create', resource: 'Backup' })
  create(@CurrentUser() user: AuthenticatedUser, @Param('instanceId') instanceId: string) {
    return this.backups.create(user.id, instanceId, user.role);
  }

  @Post('auto')
  @Audit({ action: 'instance.backup.auto', resource: 'Instance' })
  setAuto(
    @CurrentUser() user: AuthenticatedUser,
    @Param('instanceId') instanceId: string,
    @Body() body: { enabled?: boolean },
  ) {
    return this.backups.setAutoBackup(user.id, instanceId, Boolean(body?.enabled), user.role);
  }

  @Get()
  @Audit({ action: 'instance.backup.list', resource: 'Backup' })
  list(@CurrentUser() user: AuthenticatedUser, @Param('instanceId') instanceId: string) {
    return this.backups.list(user.id, instanceId, user.role);
  }

  @Get(':backupId')
  @Audit({ action: 'instance.backup.get', resource: 'Backup' })
  get(
    @CurrentUser() user: AuthenticatedUser,
    @Param('instanceId') instanceId: string,
    @Param('backupId') backupId: string,
  ) {
    return this.backups.get(user.id, instanceId, backupId, user.role);
  }

  @Get(':backupId/download')
  @Audit({ action: 'instance.backup.download', resource: 'Backup' })
  @Header('X-Content-Type-Options', 'nosniff')
  async download(
    @CurrentUser() user: AuthenticatedUser,
    @Param('instanceId') instanceId: string,
    @Param('backupId') backupId: string,
  ): Promise<StreamableFile> {
    const { file } = await this.backups.download(user.id, instanceId, backupId, user.role);
    return rawResponse(file);
  }

  @Post(':backupId/restore')
  @Audit({ action: 'instance.backup.restore', resource: 'Backup' })
  restore(
    @CurrentUser() user: AuthenticatedUser,
    @Param('instanceId') instanceId: string,
    @Param('backupId') backupId: string,
  ) {
    return this.backups.restore(user.id, instanceId, backupId, user.role);
  }

  @Delete(':backupId')
  @Audit({ action: 'instance.backup.delete', resource: 'Backup' })
  remove(
    @CurrentUser() user: AuthenticatedUser,
    @Param('instanceId') instanceId: string,
    @Param('backupId') backupId: string,
  ) {
    return this.backups.remove(user.id, instanceId, backupId, user.role);
  }
}
