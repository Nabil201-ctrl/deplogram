import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsArray,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { ALL_IMAGES } from '@nairacloud/common';

/** JSON null → undefined so @IsOptional skips the field. */
const nullToUndefined = ({ value }: { value: unknown }) => (value === null ? undefined : value);

export class CreateInstanceDto {
  @ApiProperty()
  @IsString()
  planId!: string;

  @ApiPropertyOptional({ enum: ['checkout'], default: 'checkout' })
  @IsOptional()
  @IsIn(['checkout'])
  payWith?: 'checkout';

  @ApiPropertyOptional({ example: 'web-01' })
  @IsOptional()
  @IsString()
  @MinLength(3)
  @MaxLength(32)
  @Matches(/^[a-z0-9]([a-z0-9-]{0,30}[a-z0-9])?$/, {
    message: 'hostname must be lowercase alphanumeric and dashes',
  })
  hostname?: string;

  @ApiProperty({ enum: ALL_IMAGES, example: 'ubuntu-24.04' })
  @IsString()
  @IsIn([...ALL_IMAGES])
  image!: string;

  @ApiPropertyOptional({ enum: ['os', 'app'], default: 'os' })
  @IsOptional()
  @IsIn(['os', 'app'])
  imageType?: 'os' | 'app' = 'os';

  @ApiPropertyOptional({ example: 'Nigeria' })
  @IsOptional()
  @IsString()
  region?: string;

  @ApiPropertyOptional({
    enum: ['ssh-key', 'password'],
    default: 'ssh-key',
    description: 'How to authenticate to the instance: an SSH key or a root password.',
  })
  @IsOptional()
  @IsIn(['ssh-key', 'password'])
  authMethod?: 'ssh-key' | 'password' = 'ssh-key';

  @ApiPropertyOptional({
    description: 'Root password (required when authMethod is password). Omit to generate one.',
  })
  @Transform(nullToUndefined)
  @IsOptional()
  @IsString()
  @MinLength(8)
  @MaxLength(128)
  @Matches(/^(?=.*[A-Za-z])(?=.*\d)(?=.*[!@#$%^&*()_+\-=\[\]{};':"\\|,.<>\/?]).+$/, {
    message: 'password must be at least 8 chars with a letter, a number and a symbol',
  })
  rootPassword?: string;

  @ApiPropertyOptional({ description: 'SSH key id (required when authMethod is ssh-key).' })
  @Transform(nullToUndefined)
  @IsOptional()
  @IsString()
  sshKeyId?: string;

  /**
   * App secrets and BYO dependency values (connection strings, API keys),
   * keyed by env var name. Stored encrypted on the instance as `envEnc`.
   */
  @ApiPropertyOptional({
    example: { DATABASE_URL: 'postgres://user:pw@host:5432/db', N8N_PASSWORD: '…' },
  })
  @IsOptional()
  @IsObject()
  env?: Record<string, string>;

  /**
   * Dependency keys NairaCloud should provision instead of BYO
   * (billed monthly at the dependency's managedPriceUsd). e.g. `["postgres"]`.
   */
  @ApiPropertyOptional({ example: ['postgres'] })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  managedServices?: string[];
}

export class RebuildInstanceDto {
  @ApiProperty({ enum: ALL_IMAGES })
  @IsString()
  @IsIn([...ALL_IMAGES])
  image!: string;

  @ApiPropertyOptional({
    enum: ['ssh-key', 'password'],
    description: 'Authentication method for the rebuilt instance.',
  })
  @IsOptional()
  @IsIn(['ssh-key', 'password'])
  authMethod?: 'ssh-key' | 'password';

  @ApiPropertyOptional({
    description: 'Root password (required when authMethod is password). Omit to generate one.',
  })
  @IsOptional()
  @IsString()
  @MinLength(8)
  @MaxLength(128)
  rootPassword?: string;

  @ApiPropertyOptional({ description: 'SSH key id (required when authMethod is ssh-key).' })
  @IsOptional()
  @IsString()
  sshKeyId?: string;

  /**
   * App secrets and BYO dependency values (connection strings, API keys),
   * keyed by env var name. Stored encrypted on the instance as `envEnc`.
   */
  @ApiPropertyOptional({
    example: { DATABASE_URL: 'postgres://user:pw@host:5432/db', N8N_PASSWORD: '…' },
  })
  @IsOptional()
  @IsObject()
  env?: Record<string, string>;

  /**
   * Dependency keys NairaCloud should provision instead of BYO
   * (billed monthly at the dependency's managedPriceUsd). e.g. `["postgres"]`.
   */
  @ApiPropertyOptional({ example: ['postgres'] })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  managedServices?: string[];
}

export class MetricsQueryDto {
  @ApiPropertyOptional({ enum: ['1h', '24h', '7d'], default: '1h' })
  @IsOptional()
  @IsIn(['1h', '24h', '7d'])
  range?: '1h' | '24h' | '7d' = '1h';
}

export class SetWebOriginDto {
  @ApiProperty({ example: 80, description: 'Port the website listens on inside the instance' })
  @IsInt()
  @Min(1)
  @Max(65535)
  originPort!: number;
}

export class CreateSiteRouteDto {
  @ApiProperty({
    example: 'api',
    description:
      'Site label. The default web route uses {hostname}.nairacloud.xyz; other labels use {label}-{hostname}.nairacloud.xyz',
  })
  @IsString()
  @MinLength(1)
  @MaxLength(32)
  @Matches(/^[a-z0-9]([a-z0-9-]{0,30}[a-z0-9])?$/, {
    message: 'label must be lowercase alphanumeric and dashes',
  })
  label!: string;

  @ApiProperty({ example: 3000, description: 'Port the app listens on inside the instance' })
  @IsInt()
  @Min(1)
  @Max(65535)
  originPort!: number;
}

export class UpdateSiteRouteDto {
  @ApiProperty({ example: 3000 })
  @IsInt()
  @Min(1)
  @Max(65535)
  originPort!: number;
}

export class AttachDomainDto {
  @ApiProperty({ example: 'app.example.com' })
  @IsString()
  @MinLength(4)
  @MaxLength(253)
  @Matches(
    /^(?=.{1,253}$)[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/i,
    {
      message: 'domain must be a DNS hostname (not an IP)',
    },
  )
  domain!: string;

  @ApiPropertyOptional({
    example: 'web',
    description: 'Which site on this instance receives the custom domain (default web)',
  })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(32)
  routeLabel?: string;
}

export class PublishPortDto {
  @ApiProperty({ example: 8080, description: 'Port the app listens on inside the instance' })
  @IsInt()
  @Min(1)
  @Max(65535)
  containerPort!: number;

  @ApiPropertyOptional({ enum: ['tcp'], default: 'tcp' })
  @IsOptional()
  @IsIn(['tcp'])
  protocol?: 'tcp' = 'tcp';
}
