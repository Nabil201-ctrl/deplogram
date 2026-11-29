import { Body, Controller, Delete, Get, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiCookieAuth, ApiProperty, ApiTags } from '@nestjs/swagger';
import { IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
import { CurrentUser, type AuthenticatedUser } from '@nairacloud/common';
import { SupportMacroService } from './macros.service';

class CreateMacroDto {
  @ApiProperty()
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  name!: string;

  @ApiProperty()
  @IsString()
  @MinLength(1)
  body!: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  category?: string;
}

class UpdateMacroDto {
  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  name?: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  @MinLength(1)
  body?: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  category?: string;
}

@ApiTags('Support Macros')
@ApiCookieAuth('access-cookie')
@Controller('support/macros')
export class SupportMacroController {
  constructor(private readonly macros: SupportMacroService) {}

  @Post()
  create(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateMacroDto) {
    return this.macros.create(user.id, dto);
  }

  @Get()
  list(@Query('category') category?: string) {
    return this.macros.list(category);
  }

  @Get(':id')
  get(@Param('id') id: string) {
    return this.macros.get(id);
  }

  @Patch(':id')
  update(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: UpdateMacroDto,
  ) {
    return this.macros.update(user.id, id, dto);
  }

  @Delete(':id')
  delete(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.macros.delete(user.id, id);
  }
}
