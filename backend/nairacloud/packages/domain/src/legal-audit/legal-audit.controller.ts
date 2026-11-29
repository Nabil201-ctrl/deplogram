import { Controller, Get, Query } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiBearerAuth, ApiQuery } from '@nestjs/swagger';
import { CurrentUser } from '@nairacloud/common';
import { LegalAuditLogService, AuditLogQuery } from './legal-audit.service';

interface CurrentUserPayload {
  sub: string;
  email: string;
  role: string;
}

@ApiTags('Legal')
@Controller('legal/audit')
export class LegalAuditLogController {
  constructor(private readonly auditLogService: LegalAuditLogService) {}

  @Get()
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Query legal audit logs (admin)' })
  @ApiQuery({ name: 'userId', required: false })
  @ApiQuery({ name: 'eventType', required: false })
  @ApiQuery({ name: 'documentType', required: false })
  @ApiQuery({ name: 'startDate', required: false })
  @ApiQuery({ name: 'endDate', required: false })
  @ApiQuery({ name: 'limit', type: 'number', default: 100 })
  @ApiQuery({ name: 'offset', type: 'number', default: 0 })
  async queryLogs(@CurrentUser() user: CurrentUserPayload, @Query() query: AuditLogQuery) {
    if (user.role !== 'ADMIN') return { error: 'Forbidden' };
    return this.auditLogService.queryLogs(query);
  }

  @Get('my-trail')
  @ApiBearerAuth()
  @ApiOperation({ summary: "Get current user's audit trail" })
  @ApiQuery({ name: 'limit', type: 'number', default: 50 })
  async getMyTrail(@CurrentUser() user: CurrentUserPayload, @Query('limit') limit = 50) {
    return this.auditLogService.getUserAuditTrail(user.sub, limit);
  }

  @Get('event-types')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Get available audit event types' })
  async getEventTypes() {
    return this.auditLogService.getEventTypes();
  }

  @Get('stats')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Get audit log statistics (admin)' })
  @ApiQuery({ name: 'startDate', required: false })
  @ApiQuery({ name: 'endDate', required: false })
  async getStats(
    @CurrentUser() user: CurrentUserPayload,
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
  ) {
    if (user.role !== 'ADMIN') return { error: 'Forbidden' };
    return this.auditLogService.getStats({
      startDate: startDate ? new Date(startDate) : undefined,
      endDate: endDate ? new Date(endDate) : undefined,
    });
  }
}
