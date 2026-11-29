import { Body, Controller, Delete, Get, Param, Post } from '@nestjs/common';
import { ApiCookieAuth, ApiProperty, ApiTags } from '@nestjs/swagger';
import { IsString, MaxLength, MinLength } from 'class-validator';
import { Audit, CurrentUser, type AuthenticatedUser } from '@nairacloud/common';
import { SshKeysService } from './ssh-keys.service';

class CreateSshKeyDto {
  @ApiProperty()
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  name!: string;

  @ApiProperty({ example: 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAI... user@laptop' })
  @IsString()
  @MinLength(40)
  publicKey!: string;
}

@ApiTags('SSH Keys')
@ApiCookieAuth('access-cookie')
@Controller('ssh-keys')
export class SshKeysController {
  constructor(private readonly sshKeys: SshKeysService) {}

  @Post()
  @Audit({ action: 'ssh_key.create', resource: 'SshKey' })
  create(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateSshKeyDto) {
    return this.sshKeys.create(user.id, dto.name, dto.publicKey);
  }

  @Get()
  list(@CurrentUser() user: AuthenticatedUser) {
    return this.sshKeys.list(user.id);
  }

  @Delete(':id')
  @Audit({ action: 'ssh_key.delete', resource: 'SshKey' })
  remove(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.sshKeys.remove(user.id, id);
  }
}
