import { ApiProperty } from '@nestjs/swagger';
import { IsEmail, IsString, IsUUID } from 'class-validator';

export class InitiateIdentityVerificationDto {
  @ApiProperty({ example: 'user@example.com', description: 'Email of the account owner' })
  @IsEmail()
  email!: string;
}

export class VerifyIdentityDto {
  @ApiProperty({ example: 'user@example.com' })
  @IsEmail()
  email!: string;

  @ApiProperty({ example: '123456', description: '6-digit OTP sent to the email' })
  @IsString()
  otp!: string;
}

export class CheckIdentitySessionDto {
  @ApiProperty({
    example: 'a1b2c3d4-e5f6-7890-abcd-ef1234567890',
    description: 'Session ID returned from verify',
  })
  @IsUUID()
  sessionId!: string;
}
