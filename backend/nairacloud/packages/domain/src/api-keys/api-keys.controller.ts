import { Body, Controller, Delete, Get, Param, Post } from '@nestjs/common';
import { ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { IsString, MaxLength, MinLength } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';
import { Audit, CurrentUser, type AuthenticatedUser } from '@nairacloud/common';
import { ApiKeyService } from './api-keys.service';

class CreateApiKeyDto {
  @ApiProperty()
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  name!: string;
}

@ApiTags('API Keys')
@ApiCookieAuth('access-cookie')
@Controller('api-keys')
export class ApiKeysController {
  constructor(private readonly apiKeys: ApiKeyService) {}

  @Post()
  @Audit({ action: 'api_key.create', resource: 'ApiKey' })
  @ApiOperation({ summary: 'Create an API key. The raw secret is returned once.' })
  create(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateApiKeyDto) {
    return this.apiKeys.create(user.id, dto.name);
  }

  @Get()
  list(@CurrentUser() user: AuthenticatedUser) {
    return this.apiKeys.list(user.id);
  }

  @Delete(':id')
  @Audit({ action: 'api_key.revoke', resource: 'ApiKey' })
  revoke(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.apiKeys.revoke(user.id, id);
  }
}
