import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsArray,
  IsEmail,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';

export class LegalAcceptanceDto {
  @ApiProperty({ enum: ['terms', 'privacy', 'cookies', 'acceptable-use', 'dpa'] })
  @IsString()
  documentType!: string;

  @ApiProperty({ example: '1.0.0' })
  @IsString()
  version!: string;
}

export class SignupDto {
  @ApiProperty({ example: 'ada@example.com' })
  @IsEmail()
  email!: string;

  @ApiProperty({ minLength: 8, example: 'Str0ngPass!' })
  @IsString()
  @MinLength(8)
  @MaxLength(128)
  @Matches(/^(?=.*[A-Za-z])(?=.*\d)(?=.*[!@#$%^&*()_+\-=\[\]{};':"\\|,.<>\/?]).+$/, {
    message: 'password must contain at least one letter, one number and one symbol',
  })
  password!: string;

  @ApiPropertyOptional({ example: 'Ada Lovelace' })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  name?: string;

  @ApiPropertyOptional({ example: 'nabil201', description: 'Referral code (if invited)' })
  @IsOptional()
  @IsString()
  referralCode?: string;

  @ApiProperty({
    type: [LegalAcceptanceDto],
    description: 'Required: terms and privacy acceptances',
  })
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => LegalAcceptanceDto)
  legalAcceptances!: LegalAcceptanceDto[];
}

export class LoginDto {
  @ApiProperty()
  @IsEmail()
  email!: string;

  @ApiProperty()
  @IsString()
  @MinLength(8)
  password!: string;
}

/**
 * Verifies email via the verification link token sent in the email.
 * URL-based flow only — no OTP codes.
 */
export class VerifyEmailDto {
  @ApiProperty({ example: 'verification_token_hex' })
  @IsString()
  @MinLength(1)
  token!: string;
}

export class ResendVerificationDto {
  @ApiProperty()
  @IsEmail()
  email!: string;
}

export class ForgotPasswordDto {
  @ApiProperty()
  @IsEmail()
  email!: string;
}

export class ResetPasswordDto {
  @ApiProperty()
  @IsString()
  token!: string;

  @ApiProperty()
  @IsString()
  @MinLength(8)
  @MaxLength(128)
  @Matches(/^(?=.*[A-Za-z])(?=.*\d)(?=.*[!@#$%^&*()_+\-=\[\]{};':"\\|,.<>\/?]).+$/, {
    message: 'password must contain at least one letter, one number and one symbol',
  })
  password!: string;
}

export class MfaChallengeDto {
  @ApiProperty({ example: '123456' })
  @IsString()
  @MinLength(6)
  @MaxLength(6)
  token!: string;
}
