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
import { Public, CurrentUser } from '@nairacloud/common';
import { SubprocessorManagementService, SubprocessorData } from './subprocessor-management.service';

interface CurrentUserPayload {
  sub: string;
  email: string;
  role: string;
}

@ApiTags('Legal')
@Controller('legal/subprocessors')
export class SubprocessorManagementController {
  constructor(private readonly subprocessorService: SubprocessorManagementService) {}

  @Public()
  @Get()
  @ApiOperation({ summary: 'List active subprocessors (public)' })
  @ApiQuery({ name: 'activeOnly', type: 'boolean', default: true })
  async listSubprocessors(@Query('activeOnly') activeOnly = true) {
    return this.subprocessorService.getSubprocessors(activeOnly);
  }

  @Public()
  @Get(':id')
  @ApiOperation({ summary: 'Get subprocessor details' })
  @ApiParam({ name: 'id' })
  async getSubprocessor(@Param('id') id: string) {
    return this.subprocessorService.getSubprocessor(id);
  }

  @Post()
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Add new subprocessor (admin)' })
  @ApiBody({
    schema: {
      type: 'object',
      required: ['name', 'legalEntity', 'purpose', 'location', 'transferMechanism'],
      properties: {
        name: { type: 'string' },
        legalEntity: { type: 'string' },
        purpose: { type: 'string' },
        location: { type: 'string' },
        transferMechanism: { type: 'string' },
        certifications: { type: 'array', items: { type: 'string' } },
        dpAddendumSigned: { type: 'boolean', default: false },
        dpAddendumDate: { type: 'string', format: 'date' },
      },
    },
  })
  @HttpCode(HttpStatus.CREATED)
  async createSubprocessor(
    @CurrentUser() user: CurrentUserPayload,
    @Body() body: SubprocessorData,
    @Req() req: any,
  ) {
    if (user.role !== 'ADMIN') return { error: 'Forbidden' };
    return this.subprocessorService.createSubprocessor(body, user.sub);
  }

  @Post(':id/deactivate')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Deactivate subprocessor (admin)' })
  @ApiParam({ name: 'id' })
  @HttpCode(HttpStatus.OK)
  async deactivateSubprocessor(
    @CurrentUser() user: CurrentUserPayload,
    @Param('id') id: string,
    @Req() req: any,
  ) {
    if (user.role !== 'ADMIN') return { error: 'Forbidden' };
    return this.subprocessorService.deactivateSubprocessor(id, user.sub);
  }

  @Public()
  @Post(':id/object')
  @ApiOperation({ summary: 'Submit objection to subprocessor' })
  @ApiParam({ name: 'id' })
  @ApiBody({
    schema: { type: 'object', required: ['reason'], properties: { reason: { type: 'string' } } },
  })
  @HttpCode(HttpStatus.OK)
  async submitObjection(
    @CurrentUser() user: CurrentUserPayload | undefined,
    @Param('id') id: string,
    @Body() body: { reason: string },
    @Req() req: any,
  ) {
    if (!user) return { error: 'Authentication required' };
    return this.subprocessorService.submitObjection(user.sub, id, body.reason);
  }

  @Get('objections/my')
  @ApiBearerAuth()
  @ApiOperation({ summary: "Get current user's objections" })
  async getMyObjections(@CurrentUser() user: CurrentUserPayload) {
    return this.subprocessorService.getUserObjections(user.sub);
  }

  @Get(':id/objections')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Get objections for a subprocessor (admin)' })
  @ApiParam({ name: 'id' })
  async getSubprocessorObjections(
    @CurrentUser() user: CurrentUserPayload,
    @Param('id') id: string,
  ) {
    if (user.role !== 'ADMIN') return { error: 'Forbidden' };
    return this.subprocessorService.getSubprocessorObjections(id);
  }

  @Post('objections/:objectionId/resolve')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Resolve objection (admin)' })
  @ApiParam({ name: 'objectionId' })
  @ApiBody({
    schema: {
      type: 'object',
      required: ['status'],
      properties: { status: { type: 'string', enum: ['accepted', 'rejected', 'resolved'] } },
    },
  })
  @HttpCode(HttpStatus.OK)
  async resolveObjection(
    @CurrentUser() user: CurrentUserPayload,
    @Param('objectionId') objectionId: string,
    @Body() body: { status: 'accepted' | 'rejected' | 'resolved' },
    @Req() req: any,
  ) {
    if (user.role !== 'ADMIN') return { error: 'Forbidden' };
    return this.subprocessorService.resolveObjection(objectionId, body.status, user.sub);
  }
}
