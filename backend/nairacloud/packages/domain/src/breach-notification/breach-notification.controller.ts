import {
  Controller,
  Post,
  Get,
  Param,
  Body,
  Query,
  Req,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiBearerAuth, ApiBody, ApiParam, ApiQuery } from '@nestjs/swagger';
import { CurrentUser } from '@nairacloud/common';
import { BreachNotificationService, CreateBreachInput } from './breach-notification.service';

interface CurrentUserPayload {
  sub: string;
  email: string;
  role: string;
}

@ApiTags('Legal')
@Controller('legal/breaches')
export class BreachNotificationController {
  constructor(private readonly breachService: BreachNotificationService) {}

  @Post()
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Report a data breach (security team)' })
  @ApiBody({
    schema: {
      type: 'object',
      required: ['title', 'description', 'severity', 'personalDataAffected'],
      properties: {
        title: { type: 'string' },
        description: { type: 'string' },
        severity: { type: 'string', enum: ['low', 'medium', 'high', 'critical'] },
        personalDataAffected: { type: 'boolean' },
        dataCategories: { type: 'array', items: { type: 'string' } },
        estimatedSubjects: { type: 'number' },
      },
    },
  })
  @HttpCode(HttpStatus.CREATED)
  async createBreach(
    @CurrentUser() user: CurrentUserPayload,
    @Body() body: CreateBreachInput,
    @Req() req: any,
  ) {
    if (user.role !== 'ADMIN' && user.role !== 'SUPPORT') {
      return { error: 'Forbidden' };
    }
    return this.breachService.createBreach(body, user.sub, req.ip, req.get('user-agent'));
  }

  @Get()
  @ApiBearerAuth()
  @ApiOperation({ summary: 'List breaches (admin)' })
  @ApiQuery({
    name: 'status',
    enum: ['detected', 'contained', 'investigating', 'notified-dpa', 'notified-users', 'resolved'],
  })
  @ApiQuery({ name: 'severity', enum: ['low', 'medium', 'high', 'critical'] })
  async listBreaches(
    @CurrentUser() user: CurrentUserPayload,
    @Query('status') status?: string,
    @Query('severity') severity?: string,
  ) {
    if (user.role !== 'ADMIN') return { error: 'Forbidden' };
    return this.breachService.listBreaches({ status: status as any, severity: severity as any });
  }

  @Get(':breachId')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Get breach details' })
  @ApiParam({ name: 'breachId' })
  async getBreach(@CurrentUser() user: CurrentUserPayload, @Param('breachId') breachId: string) {
    if (user.role !== 'ADMIN') return { error: 'Forbidden' };
    return this.breachService.getBreach(breachId);
  }

  @Post(':breachId/contain')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Mark breach as contained' })
  @ApiParam({ name: 'breachId' })
  @ApiBody({
    schema: {
      type: 'object',
      required: ['containmentActions'],
      properties: { containmentActions: { type: 'array', items: { type: 'string' } } },
    },
  })
  @HttpCode(HttpStatus.OK)
  async containBreach(
    @CurrentUser() user: CurrentUserPayload,
    @Param('breachId') breachId: string,
    @Body() body: { containmentActions: string[] },
    @Req() req: any,
  ) {
    if (user.role !== 'ADMIN') return { error: 'Forbidden' };
    return this.breachService.containBreach(breachId, body.containmentActions, user.sub);
  }

  @Post(':breachId/notify-dpa')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Notify DPA/Supervisory Authority (GDPR Art. 33)' })
  @ApiParam({ name: 'breachId' })
  @ApiBody({ schema: { type: 'object', properties: { dpaReference: { type: 'string' } } } })
  @HttpCode(HttpStatus.OK)
  async notifyDpa(
    @CurrentUser() user: CurrentUserPayload,
    @Param('breachId') breachId: string,
    @Body() body: { dpaReference?: string },
    @Req() req: any,
  ) {
    if (user.role !== 'ADMIN') return { error: 'Forbidden' };
    return this.breachService.notifyDpa(breachId, user.sub, body.dpaReference);
  }

  @Post(':breachId/notify-users')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Notify affected users (GDPR Art. 34)' })
  @ApiParam({ name: 'breachId' })
  @ApiBody({
    schema: {
      type: 'object',
      properties: { channels: { type: 'array', items: { type: 'string' }, default: ['email'] } },
    },
  })
  @HttpCode(HttpStatus.OK)
  async notifyUsers(
    @CurrentUser() user: CurrentUserPayload,
    @Param('breachId') breachId: string,
    @Body() body: { channels?: string[] },
    @Req() req: any,
  ) {
    if (user.role !== 'ADMIN') return { error: 'Forbidden' };
    return this.breachService.notifyUsers(breachId, user.sub, body.channels || ['email']);
  }

  @Post(':breachId/resolve')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Resolve breach with root cause analysis' })
  @ApiParam({ name: 'breachId' })
  @ApiBody({
    schema: {
      type: 'object',
      required: ['rootCause', 'preventionMeasures'],
      properties: {
        rootCause: { type: 'string' },
        preventionMeasures: { type: 'array', items: { type: 'string' } },
      },
    },
  })
  @HttpCode(HttpStatus.OK)
  async resolveBreach(
    @CurrentUser() user: CurrentUserPayload,
    @Param('breachId') breachId: string,
    @Body() body: { rootCause: string; preventionMeasures: string[] },
    @Req() req: any,
  ) {
    if (user.role !== 'ADMIN') return { error: 'Forbidden' };
    return this.breachService.resolveBreach(
      breachId,
      body.rootCause,
      body.preventionMeasures,
      user.sub,
    );
  }

  @Post('check-overdue')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Check for overdue DPA notifications (cron)' })
  @HttpCode(HttpStatus.OK)
  async checkOverdue(@CurrentUser() user: CurrentUserPayload) {
    if (user.role !== 'ADMIN') return { error: 'Forbidden' };
    return this.breachService.checkOverdueNotifications();
  }
}
