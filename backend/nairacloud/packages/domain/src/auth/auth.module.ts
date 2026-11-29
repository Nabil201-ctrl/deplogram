import { Module, forwardRef } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtModule } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import { ApiKeysModule } from '../api-keys/api-keys.module';
import { CookieConsentModule } from '../cookie-consent/cookie-consent.module';
import { CsAgentModule } from '../cs-agent/cs-agent.module';
import { LegalAcceptanceModule } from '../legal-acceptance/legal-acceptance.module';
import { ReferralsModule } from '../referrals/referrals.module';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { GoogleAuthService } from './google-auth.service';
import { CombinedAuthGuard } from './combined-auth.guard';
import { CsrfGuard } from './csrf.guard';
import { JwtAuthGuard } from './jwt-auth.guard';
import { JwtStrategy } from './jwt.strategy';
import { PartnerAuthService } from './partner-auth.service';

@Module({
  imports: [
    PassportModule.register({ defaultStrategy: 'jwt' }),
    JwtModule.registerAsync({
      useFactory: (config: ConfigService) => ({
        secret: config.getOrThrow('JWT_ACCESS_SECRET'),
        signOptions: { expiresIn: config.get('JWT_ACCESS_TTL', '15m') },
      }),
      inject: [ConfigService],
    }),
    forwardRef(() => ApiKeysModule),
    forwardRef(() => CsAgentModule),
    CookieConsentModule,
    LegalAcceptanceModule,
    ReferralsModule,
  ],
  controllers: [AuthController],
  providers: [
    AuthService,
    GoogleAuthService,
    JwtStrategy,
    JwtAuthGuard,
    CsrfGuard,
    CombinedAuthGuard,
    PartnerAuthService,
  ],
  exports: [
    AuthService,
    JwtAuthGuard,
    CsrfGuard,
    CombinedAuthGuard,
    JwtModule,
    PartnerAuthService,
    GoogleAuthService,
  ],
})
export class AuthModule {}
