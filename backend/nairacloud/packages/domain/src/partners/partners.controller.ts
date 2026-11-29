import { Body, Controller, Delete, Get, Param, Patch, Post, Query } from '@nestjs/common';
import {
  ApiCookieAuth,
  ApiOperation,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import { IsEmail, IsInt, IsOptional, IsString, MinLength, ValidateNested } from 'class-validator';
import { Type } from 'class-transformer';
import { Audit, CurrentUser, Roles, type AuthenticatedUser } from '@nairacloud/common';
import { PaginationQueryDto } from '@nairacloud/common';
import { PartnersService } from './partners.service';

class CreatePartnerDto {
  @ApiProperty()
  @IsString()
  @MinLength(2)
  companyName!: string;

  @ApiProperty()
  @IsEmail()
  contactEmail!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  website?: string;

  @ApiPropertyOptional({ enum: ['standard', 'premium', 'enterprise'] })
  @IsOptional()
  @IsString()
  tier?: 'standard' | 'premium' | 'enterprise';

  @ApiPropertyOptional({ minimum: 0, maximum: 1 })
  @IsOptional()
  @IsInt()
  wholesaleDiscount?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Object)
  rateCard?: Record<string, number>;

  @ApiPropertyOptional({ default: 0 })
  @IsOptional()
  @IsInt()
  maxInstances?: number;
}

class UpdatePartnerDto {
  @ApiPropertyOptional()
  @IsOptional()
  @MinLength(2)
  @IsString()
  companyName?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsEmail()
  contactEmail?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  website?: string;

  @ApiPropertyOptional({ enum: ['standard', 'premium', 'enterprise'] })
  @IsOptional()
  @IsString()
  tier?: 'standard' | 'premium' | 'enterprise';

  @ApiPropertyOptional({ minimum: 0, maximum: 1 })
  @IsOptional()
  @IsInt()
  wholesaleDiscount?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Object)
  rateCard?: Record<string, number>;

  @ApiPropertyOptional()
  @IsOptional()
  @IsInt()
  maxInstances?: number;
}

@ApiTags('Partners')
@ApiCookieAuth('access-cookie')
@Roles('ADMIN')
@Controller('admin/partners')
export class PartnersController {
  constructor(private readonly partners: PartnersService) {}

  @Get()
  @ApiOperation({ summary: 'List all hosting-platform partner programs (admin-only).' })
  list(@Query() q: PaginationQueryDto & { search?: string }) {
    return this.partners.list({ page: q.page, limit: q.limit, search: q.search });
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get a hosting-platform partner program by ID.' })
  async get(@Param('id') id: string) {
    return this.partners.get(id);
  }

  @Post()
  @Audit({ action: 'partner.create', resource: 'PartnerProgram' })
  @ApiOperation({
    summary:
      'Create a hosting-platform partner program. The platform gets a partner token (nc_partner_*) to provision instances for its customers and upload build logs; it is billed wholesale.',
  })
  async create(@Body() body: CreatePartnerDto, @CurrentUser() user: AuthenticatedUser) {
    return this.partners.create(
      {
        companyName: body.companyName,
        contactEmail: body.contactEmail,
        website: body.website,
        tier: body.tier,
        wholesaleDiscount: body.wholesaleDiscount,
        rateCard: body.rateCard,
        maxInstances: body.maxInstances,
      },
      user.id,
    );
  }

  @Patch(':id')
  @Audit({ action: 'partner.update', resource: 'PartnerProgram' })
  @ApiOperation({ summary: 'Update a partnership program (discount, rate card, capacity limits).' })
  async update(@Param('id') id: string, @Body() body: UpdatePartnerDto) {
    return this.partners.update(id, {
      companyName: body.companyName,
      contactEmail: body.contactEmail,
      website: body.website,
      tier: body.tier,
      wholesaleDiscount: body.wholesaleDiscount,
      rateCard: body.rateCard,
      maxInstances: body.maxInstances,
    });
  }

  @Post(':id/activate')
  @Audit({ action: 'partner.activate', resource: 'PartnerProgram' })
  @ApiOperation({ summary: 'Reactivate a deactivated partnership program.' })
  async activate(@Param('id') id: string) {
    return this.partners.activate(id);
  }

  @Post(':id/deactivate')
  @Audit({ action: 'partner.deactivate', resource: 'PartnerProgram' })
  @ApiOperation({ summary: 'Deactivate a partnership program (invalidates its API token).' })
  async deactivate(@Param('id') id: string) {
    return this.partners.deactivate(id);
  }

  @Post(':id/regenerate-token')
  @Audit({ action: 'partner.token_rotate', resource: 'PartnerProgram' })
  @ApiOperation({
    summary: 'Rotate the partner API token; the old token is immediately invalidated.',
  })
  async regenerateToken(@Param('id') id: string) {
    return this.partners.regenerateToken(id);
  }

  @Delete(':id')
  @Audit({ action: 'partner.delete', resource: 'PartnerProgram' })
  @ApiOperation({ summary: 'Delete a partnership program and all its data.' })
  async delete(@Param('id') id: string) {
    return this.partners.delete(id);
  }
}
