import { Body, Controller, Get, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiCookieAuth, ApiProperty, ApiTags } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
import {
  CurrentUser,
  PaginationQueryDto,
  SUPPORT_CATEGORIES,
  SUPPORT_PRIORITIES,
  type AuthenticatedUser,
} from '@nairacloud/common';
import { SupportService } from './support.service';

class CreateTicketDto {
  @ApiProperty({ enum: SUPPORT_CATEGORIES })
  @IsString()
  category!: string;

  @ApiProperty()
  @IsString()
  @MinLength(3)
  @MaxLength(120)
  subject!: string;

  @ApiProperty()
  @IsString()
  @MinLength(10)
  body!: string;

  @ApiProperty({ enum: SUPPORT_PRIORITIES, required: false })
  @IsOptional()
  @IsIn(SUPPORT_PRIORITIES)
  priority?: string;
}

class MessageDto {
  @IsString()
  @MinLength(1)
  body!: string;
}

class ReplyDto {
  @ApiProperty({ example: 'Thanks for the help!' })
  @IsString()
  @MinLength(1)
  message!: string;
}

class PatchTicketDto {
  @IsOptional()
  @IsIn(['open', 'pending', 'resolved'])
  status?: string;

  @IsOptional()
  @IsIn(SUPPORT_PRIORITIES)
  priority?: string;
}

class AssignTicketDto {
  @ApiProperty()
  @IsString()
  assigneeId!: string;
}

@ApiTags('Support')
@ApiCookieAuth('access-cookie')
@Controller('support')
export class SupportController {
  constructor(private readonly support: SupportService) {}

  @Post()
  create(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateTicketDto) {
    return this.support.create(user.id, dto);
  }

  @Get()
  list(@CurrentUser() user: AuthenticatedUser, @Query() q: PaginationQueryDto) {
    return this.support.list(user.id, q.page, q.limit, user.role);
  }

  @Get('sla/stats')
  slaStats(@CurrentUser() user: AuthenticatedUser) {
    return this.support.getSlaStats(user.role);
  }

  @Get(':id')
  get(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.support.get(user.id, id, user.role);
  }

  @Post(':id/reply')
  reply(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string, @Body() dto: ReplyDto) {
    return this.support.addMessage(user.id, id, dto.message, user.role);
  }

  @Post(':id/messages')
  message(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: MessageDto,
  ) {
    return this.support.addMessage(user.id, id, dto.body, user.role);
  }

  @Patch(':id')
  patch(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: PatchTicketDto,
  ) {
    return this.support.patch(user.id, id, dto.status ?? 'resolved', user.role);
  }

  @Post(':id/assign')
  assign(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: AssignTicketDto,
  ) {
    return this.support.assignTicket(id, dto.assigneeId, user.role);
  }
}
