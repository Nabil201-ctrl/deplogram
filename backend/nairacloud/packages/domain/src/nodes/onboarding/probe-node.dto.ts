import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';

export class ProbeNodeDto {
  @IsString()
  @IsNotEmpty()
  ip!: string;

  @IsOptional()
  @IsString()
  sshUser?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(65535)
  sshPort?: number;

  @IsOptional()
  @IsString()
  sshPassword?: string;

  @IsOptional()
  @IsString()
  sshPrivateKey?: string;

  @IsOptional()
  @IsString()
  sshPublicKey?: string;

  @IsOptional()
  @IsString()
  sshPrivateKeyPassphrase?: string;

  @IsOptional()
  @IsInt()
  @Min(2_000)
  timeoutMs?: number;
}

export class SellSliceDto {
  @IsInt()
  @Min(1)
  @Max(256)
  cpu!: number;

  @IsInt()
  @Min(64)
  ramMb!: number;

  @IsInt()
  @Min(1)
  storageGb!: number;

  @IsInt()
  @Min(1)
  qty!: number;
}

export class SellPlanDto {
  @IsIn(['one', 'split'])
  mode!: 'one' | 'split';

  @IsOptional()
  @ValidateNested({ each: true })
  @Type(() => SellSliceDto)
  cuts?: SellSliceDto[];
}
