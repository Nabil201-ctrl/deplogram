import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsArray, IsObject, IsOptional, IsString } from 'class-validator';

export class CreateClusterDto {
  @ApiProperty({ example: 'chatwoot' })
  @IsString()
  appId!: string;

  @ApiProperty({ example: 'plan_pro' })
  @IsString()
  planId!: string;

  /**
   * Values the customer supplies for the app's declared dependencies, keyed by
   * the dependency's `envKey` (e.g. `{ DATABASE_URL: "postgres://..." }`).
   * Stored encrypted; only required for dependencies the customer does not
   * hand to NairaCloud via `managedServices`.
   */
  @ApiPropertyOptional({ example: { DATABASE_URL: 'postgres://user:pw@host:5432/db' } })
  @IsOptional()
  @IsObject()
  env?: Record<string, string>;

  /**
   * Dependency keys NairaCloud should provision instead (billed monthly at the
   * dependency's `managedPriceUsd`). e.g. `["postgres"]`.
   */
  @ApiPropertyOptional({ example: ['postgres'] })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  managedServices?: string[];
}
