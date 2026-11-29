import { Body, Controller, Delete, Get, Patch } from '@nestjs/common';
import { ApiCookieAuth, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { IsBoolean, IsOptional, IsString, MaxLength, MinLength, Matches } from 'class-validator';
import { Audit, CurrentUser, type AuthenticatedUser } from '@nairacloud/common';
import { UsersService } from './users.service';
import { AuthService } from '../auth/auth.service';

class UpdateMeDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(80)
  name?: string;
}

class ChangePasswordDto {
  @IsString()
  currentPassword!: string;

  @IsString()
  @MinLength(8)
  @MaxLength(128)
  @Matches(/^(?=.*[A-Za-z])(?=.*\d).+$/)
  newPassword!: string;
}

class NotificationSettingsDto {
  @IsOptional()
  @IsBoolean()
  emailInstanceAlerts?: boolean;
  @IsOptional()
  @IsBoolean()
  emailBillingAlerts?: boolean;
  @IsOptional()
  @IsBoolean()
  emailMarketing?: boolean;
  @IsOptional()
  @IsBoolean()
  inAppAlerts?: boolean;
}

@ApiTags('Users')
@ApiCookieAuth('access-cookie')
@Controller('users')
export class UsersController {
  constructor(
    private readonly users: UsersService,
    private readonly auth: AuthService,
  ) {}

  @Get('me')
  me(@CurrentUser() user: AuthenticatedUser) {
    return this.users.getMe(user.id);
  }

  @Patch('me')
  @Audit({ action: 'user.update', resource: 'User' })
  update(@CurrentUser() user: AuthenticatedUser, @Body() dto: UpdateMeDto) {
    return this.users.updateMe(user.id, dto);
  }

  @Patch('me/password')
  @Audit({ action: 'user.password_change', resource: 'User' })
  changePassword(@CurrentUser() user: AuthenticatedUser, @Body() dto: ChangePasswordDto) {
    return this.auth.changePassword(user.id, dto.currentPassword, dto.newPassword);
  }

  @Delete('me')
  @Audit({ action: 'user.delete', resource: 'User' })
  remove(@CurrentUser() user: AuthenticatedUser) {
    return this.users.deleteMe(user.id);
  }

  @Get('me/notifications-settings')
  getNotif(@CurrentUser() user: AuthenticatedUser) {
    return this.users.getNotificationSettings(user.id);
  }

  @Patch('me/notifications-settings')
  patchNotif(@CurrentUser() user: AuthenticatedUser, @Body() dto: NotificationSettingsDto) {
    return this.users.updateNotificationSettings(user.id, dto);
  }
}
