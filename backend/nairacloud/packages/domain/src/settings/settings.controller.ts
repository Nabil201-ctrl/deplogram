import { Body, Controller, Get, Patch } from '@nestjs/common';
import { ApiCookieAuth, ApiTags } from '@nestjs/swagger';
import { CurrentUser, type AuthenticatedUser, Public, RolesGuard } from '@nairacloud/common';
import { SettingsService } from './settings.service';
import { UseGuards } from '@nestjs/common';

@ApiTags('Settings')
@ApiCookieAuth('access-cookie')
@UseGuards(RolesGuard)
@Controller('settings')
export class SettingsController {
  constructor(private readonly settings: SettingsService) {}

  /** Public customer-facing switches (provisioning notice). No auth required. */
  @Public()
  @Get('public')
  publicSettings() {
    return this.settings.public();
  }

  @Get()
  all(@CurrentUser() user: AuthenticatedUser) {
    if (user.role !== 'ADMIN') {
      return { liveChat: { provider: 'none' } };
    }
    return this.settings.all();
  }

  @Patch()
  update(@CurrentUser() user: AuthenticatedUser, @Body() body: Record<string, unknown>) {
    if (user.role !== 'ADMIN') {
      return { error: 'Forbidden' };
    }
    return this.settings.patch(body);
  }
}
