import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';

export class CreateMigrationDto {
  @ApiPropertyOptional({ example: 'Old production server' })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  name?: string;

  @ApiProperty({ example: '203.0.113.10' })
  @IsString()
  @MinLength(1)
  @MaxLength(253)
  sourceHost!: string;

  @ApiPropertyOptional({ example: 22, default: 22 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(65535)
  sourcePort?: number;

  @ApiProperty({ example: 'root' })
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  username!: string;

  @ApiProperty({ enum: ['ssh-key', 'ssh-password'] })
  @IsIn(['ssh-key', 'ssh-password'])
  authMethod!: 'ssh-key' | 'ssh-password';

  @ApiPropertyOptional({ description: 'SSH password (never returned by the API).' })
  @IsOptional()
  @IsString()
  @MaxLength(1024)
  password?: string;

  @ApiPropertyOptional({ description: 'PEM private key (never returned by the API).' })
  @IsOptional()
  @IsString()
  @MaxLength(20_000)
  privateKey?: string;

  @ApiPropertyOptional({ description: 'Passphrase for an encrypted private key.' })
  @IsOptional()
  @IsString()
  @MaxLength(1024)
  passphrase?: string;

  @ApiPropertyOptional({ description: 'Existing NairaCloud instance to migrate into.' })
  @IsOptional()
  @IsString()
  destinationInstanceId?: string;

  @ApiPropertyOptional({
    description: 'Expected SHA256 host-key fingerprint, if the customer already knows it.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  hostKeyFingerprint?: string;

  @ApiPropertyOptional({ example: 'old.example.com' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  label?: string;
}

export class AssessMigrationDto {
  @ApiPropertyOptional({ description: 'Choose or change the destination instance.' })
  @IsOptional()
  @IsString()
  destinationInstanceId?: string;
}

export class ApproveMigrationDto {
  @ApiProperty({ type: [String], description: 'Applications the customer approved.' })
  @IsArray()
  @ArrayMaxSize(200)
  @IsString({ each: true })
  selectedApplicationIds!: string[];

  @ApiProperty({ type: [String], description: 'Databases the customer approved.' })
  @IsArray()
  @ArrayMaxSize(200)
  @IsString({ each: true })
  selectedDatabaseIds!: string[];

  @ApiPropertyOptional({ description: 'Destination instance to migrate into.' })
  @IsOptional()
  @IsString()
  destinationInstanceId?: string;

  @ApiProperty({ description: 'Customer confirms the source is safe to read and copy.' })
  @IsBoolean()
  confirm!: boolean;
}

export class VerifyMigrationDto {
  @ApiProperty({ description: 'Customer confirms the migrated site/app works.' })
  @IsBoolean()
  confirmed!: boolean;

  @ApiPropertyOptional({ example: 'Homepage and checkout tested.' })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  notes?: string;
}

export class CutoverMigrationDto {
  @ApiProperty({
    description:
      'Customer confirms they changed DNS/traffic themselves. NairaCloud never changes DNS automatically.',
  })
  @IsBoolean()
  dnsChangedByCustomer!: boolean;

  @ApiProperty({ description: 'Customer confirms cutover.' })
  @IsBoolean()
  confirm!: boolean;
}

export class MigrationLogQueryDto {
  @ApiPropertyOptional({ default: 200 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(500)
  limit?: number;
}

export class MigrationHostKeyConfirmDto {
  @ApiProperty({ description: 'Fingerprint captured on first connect.' })
  @Matches(/^[A-Za-z0-9+/=:._-]{20,200}$/)
  fingerprint!: string;
}
