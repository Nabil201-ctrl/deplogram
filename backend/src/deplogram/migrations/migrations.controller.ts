import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  NotImplementedException,
  Param,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import type { Request } from 'express';
import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import {
  ApiBody,
  ApiCookieAuth,
  ApiOperation,
  ApiParam,
  ApiQuery,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { requireUser } from '../auth/require-auth.js';
import { CreateMigrationInput, MigrationsService } from './migrations.service.js';

class CreateMigrationDto implements CreateMigrationInput {
  @IsOptional() @IsString() @MaxLength(80)
  name?: string;

  @IsString() @MinLength(1) @MaxLength(253)
  sourceHost!: string;

  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(65535)
  sourcePort?: number;

  @IsString() @MinLength(1) @MaxLength(64)
  username!: string;

  @IsIn(['ssh-key', 'ssh-password'])
  authMethod!: 'ssh-key' | 'ssh-password';

  @IsOptional() @IsString() @MaxLength(1024)
  password?: string;

  @IsOptional() @IsString() @MaxLength(20000)
  privateKey?: string;

  @IsOptional() @IsString() @MaxLength(1024)
  passphrase?: string;

  @IsOptional() @IsString() @MaxLength(128)
  destinationInstanceId?: string;

  @IsOptional() @IsString() @MaxLength(200)
  label?: string;
}

class ConfirmHostKeyDto {
  @IsString() @MinLength(1) @MaxLength(512)
  fingerprint!: string;
}

class MigrationLogQuery {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(1000)
  limit = 300;
}

/**
 * Migration planner records.
 *
 * The list/detail/manifest/log endpoints are backed by the `migrations` table
 * in Postgres. The discovery and transfer engine (SSH inspection, cutover) is a
 * separate service that is not deployed here, so those actions answer 501
 * instead of pretending a migration ran.
 */
@ApiTags('migrations')
@ApiCookieAuth()
@Controller('v1/migrations')
export class MigrationsController {
  constructor(@Inject(MigrationsService) private readonly migrations: MigrationsService) {}

  @Get()
  @HttpCode(200)
  @ApiOperation({ summary: 'List the signed-in user’s migrations' })
  list(@Req() req: Request) {
    return this.migrations.list(requireUser(req).id);
  }

  @Post()
  @HttpCode(201)
  @ApiOperation({ summary: 'Create a migration plan' })
  @ApiBody({ type: CreateMigrationDto })
  create(@Req() req: Request, @Body() body: CreateMigrationDto) {
    return this.migrations.create(requireUser(req).id, body);
  }

  @Get(':id/manifest')
  @HttpCode(200)
  @ApiOperation({ summary: 'Get the discovery manifest for a migration' })
  @ApiParam({ name: 'id' })
  manifest(@Req() req: Request, @Param('id') id: string) {
    return this.migrations.manifest(requireUser(req).id, id);
  }

  @Get(':id/logs')
  @HttpCode(200)
  @ApiOperation({ summary: 'Get migration logs' })
  @ApiParam({ name: 'id' })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  logs(@Req() req: Request, @Param('id') id: string, @Query() query: MigrationLogQuery) {
    return this.migrations.logs(requireUser(req).id, id, query.limit);
  }

  @Get(':id')
  @HttpCode(200)
  @ApiOperation({ summary: 'Get a migration' })
  @ApiParam({ name: 'id' })
  get(@Req() req: Request, @Param('id') id: string) {
    return this.migrations.get(requireUser(req).id, id);
  }

  @Delete(':id')
  @HttpCode(200)
  @ApiOperation({ summary: 'Delete a migration plan' })
  @ApiParam({ name: 'id' })
  @ApiResponse({ status: 200, description: 'Deleted' })
  async remove(@Req() req: Request, @Param('id') id: string) {
    await this.migrations.remove(requireUser(req).id, id);
    return { ok: true };
  }

  @Post(':id/confirm-host-key')
  @HttpCode(200)
  @ApiOperation({ summary: 'Confirm the source host key fingerprint' })
  @ApiParam({ name: 'id' })
  confirmHostKey(@Req() req: Request, @Param('id') id: string, @Body() body: ConfirmHostKeyDto) {
    return this.migrations.confirmHostKey(requireUser(req).id, id, body.fingerprint);
  }

  @Post(':id/:action')
  @HttpCode(200)
  @ApiOperation({ summary: 'Run a migration action (discovery/transfer engine)' })
  @ApiParam({ name: 'id' })
  action(@Param('action') action: string): never {
    throw new NotImplementedException(
      `The migration "${action}" action needs the discovery/transfer engine, which is not deployed on this API. ` +
        'The migration record is saved and safe to keep.',
    );
  }
}
