import { Body, Controller, Get, Post, Req, Res } from '@nestjs/common';
import { ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Logger } from '@nestjs/common';
import { Request, Response } from 'express';
import {
  AppError,
  CurrentUser,
  Public,
  SkipCsrf,
  randomToken,
  type AuthenticatedUser,
} from '@nairacloud/common';
import { AuthService } from './auth.service';
import { GoogleAuthService } from './google-auth.service';
import { clearAuthCookies, setAuthCookies } from './cookies';
import {
  ForgotPasswordDto,
  LoginDto,
  MfaChallengeDto,
  ResendVerificationDto,
  ResetPasswordDto,
  SignupDto,
  VerifyEmailDto,
} from './dto/auth.dto';
import { ConfigService } from '@nestjs/config';

@ApiTags('Auth')
@Controller('auth')
export class AuthController {
  private readonly logger = new Logger(AuthController.name);

  constructor(
    private readonly auth: AuthService,
    private readonly config: ConfigService,
    private readonly googleAuth: GoogleAuthService,
  ) {}

  @Public()
  @SkipCsrf()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post('signup')
  @ApiOperation({ summary: 'Create an account and send a verification link by email' })
  async signup(@Body() dto: SignupDto, @Req() req: Request) {
    return this.auth.signup(dto, clientIp(req), dto.legalAcceptances);
  }

  @Public()
  @SkipCsrf()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('verify-email')
  @ApiOperation({ summary: 'Verify email with the verification link token and start a session' })
  async verifyEmail(
    @Body() dto: VerifyEmailDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.auth.verifyEmail(dto, clientIp(req), req.headers['user-agent']);
    setAuthCookies(res, this.config, {
      access: result.access,
      refresh: result.refresh,
      csrf: result.csrf,
    });
    return {
      message: result.message,
      user: result.user,
      mfaRequired: result.mfaRequired,
      onboardingComplete: result.onboardingComplete === true,
    };
  }

  @Public()
  @SkipCsrf()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post('resend-verification')
  @ApiOperation({ summary: 'Resend the email verification link' })
  resend(@Body() dto: ResendVerificationDto) {
    return this.auth.resendVerification(dto.email);
  }

  @Public()
  @SkipCsrf()
  @Throttle({ default: { limit: 8, ttl: 60_000 } })
  @Post('login')
  @ApiOperation({
    summary: 'Log in. Sets nc_access, nc_refresh (httpOnly) and nc_csrf cookies.',
  })
  async login(
    @Body() dto: LoginDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.auth.login(
      dto.email,
      dto.password,
      clientIp(req),
      req.headers['user-agent'],
    );
    setAuthCookies(res, this.config, {
      access: result.access,
      refresh: result.refresh,
      csrf: result.csrf,
    });
    return {
      user: result.user,
      mfaRequired: result.mfaRequired,
      onboardingComplete: result.onboardingComplete === true,
    };
  }

  @Public()
  @SkipCsrf()
  @Get('google/login')
  @ApiOperation({ summary: 'Redirect to Google to start OAuth sign-in / sign-up' })
  async googleLogin(@Req() req: Request, @Res() res: Response) {
    const state = randomToken(24);
    // Store state in a short-lived cookie so the callback can verify it.
    // Use COOKIE_DOMAIN (.nairacloud.xyz) so the cookie is sent on Google's
    // redirect back to api.nairacloud.xyz from www.nairacloud.xyz.
    const cookieDomain = this.config.get<string>('COOKIE_DOMAIN') || undefined;
    res.cookie('nc_google_oauth_state', state, {
      httpOnly: true,
      secure: this.config.get<boolean>('COOKIE_SECURE') === true,
      sameSite: 'lax',
      domain: cookieDomain,
      path: '/',
      maxAge: 10 * 60 * 1000,
    });
    const url = this.googleAuth.getAuthorizationUrl(state);
    return res.redirect(url);
  }

  @Public()
  @SkipCsrf()
  @Get('google/callback')
  @ApiOperation({ summary: 'Google OAuth callback — exchanges code and starts a session' })
  async googleCallback(@Req() req: Request, @Res() res: Response) {
    const frontendBase = (this.config.get<string>('FRONTEND_URL') ?? 'http://localhost:3001')
      .trim()
      .replace(/\/+$/, '');
    const code = req.query.code as string | undefined;
    const error = req.query.error as string | undefined;
    const state = req.query.state as string | undefined;
    const cookieState = req.cookies?.['nc_google_oauth_state'];

    if (error || !code || !state || state !== cookieState) {
      const reason = error
        ? `google_error=${error}`
        : !code
          ? 'missing_code'
          : !state
            ? 'missing_state'
            : `state_mismatch(query=${state}, cookie=${cookieState ?? 'none'})`;
      this.logger?.error?.(`Google OAuth callback failed: ${reason}`);
      return res.redirect(`${frontendBase}/login?error=oauth_failed`);
    }

    res.clearCookie('nc_google_oauth_state', { path: '/' });

    try {
      const info = await this.googleAuth.verifyCode(code);
      const clientIp =
        (req.headers['x-forwarded-for'] as string | undefined)?.split(',')[0]?.trim() ??
        req.ip ??
        '0.0.0.0';
      const result = await this.auth.googleLogin(info, clientIp, req.headers['user-agent']);

      // Unverified accounts get no session: send them to the verification page
      // instead of setting cookies and letting them walk into the app.
      if (result.needsVerification) {
        const verifyUrl = new URL(`${frontendBase}/verify-email`);
        verifyUrl.searchParams.set('email', result.user.email);
        return res.redirect(verifyUrl.toString());
      }

      // Set auth cookies then redirect to the frontend.
      setAuthCookies(res, this.config, {
        access: result.access,
        refresh: result.refresh,
        csrf: result.csrf,
      });
      const redirectUrl = result.isNew ? `${frontendBase}/onboarding` : `${frontendBase}/dashboard`;
      return res.redirect(redirectUrl);
    } catch (err) {
      this.logger?.error?.(
        `Google OAuth callback failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      return res.redirect(`${frontendBase}/login?error=oauth_failed`);
    }
  }

  @SkipCsrf()
  @Post('logout')
  @ApiCookieAuth('access-cookie')
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const refreshName = this.config.get<string>('COOKIE_REFRESH', 'nc_refresh');
    await this.auth.logout(req.cookies?.[refreshName]);
    clearAuthCookies(res, this.config);
    return { message: 'Logged out' };
  }

  @Public()
  @SkipCsrf()
  @Post('refresh')
  @ApiOperation({ summary: 'Rotate access token using the refresh cookie' })
  async refresh(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const refreshName = this.config.get<string>('COOKIE_REFRESH', 'nc_refresh');
    try {
      const tokens = await this.auth.refresh(
        req.cookies?.[refreshName],
        clientIp(req),
        req.headers['user-agent'],
      );
      setAuthCookies(res, this.config, tokens);
      return { message: 'Token refreshed' };
    } catch {
      // Do not rethrow: Nest's exception filter would send the body without the
      // Clear-Cookie headers, leaving a dead nc_access that middleware treats as
      // signed-in (login↔dashboard loop, /v1/instances 401 forever).
      clearAuthCookies(res, this.config);
      res.status(401);
      return {
        success: false,
        error: { code: 'UNAUTHORIZED', message: 'Session expired' },
      };
    }
  }

  @Public()
  @SkipCsrf()
  @Post('forgot-password')
  forgot(@Body() dto: ForgotPasswordDto) {
    return this.auth.forgotPassword(dto.email);
  }

  @Public()
  @SkipCsrf()
  @Post('reset-password')
  reset(@Body() dto: ResetPasswordDto) {
    return this.auth.resetPassword(dto.token, dto.password);
  }

  // ── MFA (TOTP) ───────────────────────────────────────────────────────────

  @ApiCookieAuth('access-cookie')
  @SkipCsrf()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post('mfa/setup')
  @ApiOperation({
    summary:
      'Generate a TOTP secret for MFA enrollment. Returns an otpauth:// URI + secret to scan with an authenticator app. Does NOT enable 2FA until /mfa/verify-code is called.',
  })
  mfaSetup(@CurrentUser() user: AuthenticatedUser) {
    return this.auth.mfaSetup(user.id);
  }

  @ApiCookieAuth('access-cookie')
  @SkipCsrf()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post('mfa/verify-code')
  @ApiOperation({
    summary:
      'Confirm the TOTP code from your authenticator app to enable two-factor authentication on your account.',
  })
  mfaEnable(@CurrentUser() user: AuthenticatedUser, @Body() dto: MfaChallengeDto) {
    return this.auth.mfaEnable(user.id, dto.token);
  }

  @ApiCookieAuth('access-cookie')
  @SkipCsrf()
  @Throttle({ default: { limit: 8, ttl: 60_000 } })
  @Post('mfa/challenge')
  @ApiOperation({
    summary:
      'Complete the post-login MFA challenge with a TOTP code. On success swaps the session for an MFA-verified access token (required for admin endpoints).',
  })
  async mfaChallenge(
    @Body() dto: MfaChallengeDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    // The just-issued (pre-MFA) access token is required to bind the challenge.
    const user = req.user as AuthenticatedUser | undefined;
    if (!user || user.authMethod !== 'jwt') {
      throw new AppError('UNAUTHORIZED', 'MFA challenge requires a login session', 401);
    }
    const tokens = await this.auth.verifyMfaChallenge(
      user.id,
      dto.token,
      clientIp(req),
      req.headers['user-agent'],
    );
    setAuthCookies(res, this.config, tokens);
    return { mfaVerified: true };
  }

  @ApiCookieAuth('access-cookie')
  @SkipCsrf()
  @Post('mfa/disable')
  @ApiOperation({
    summary: 'Disable two-factor authentication (requires a valid current TOTP code).',
  })
  mfaDisable(@CurrentUser() user: AuthenticatedUser, @Body() dto: MfaChallengeDto) {
    return this.auth.mfaDisable(user.id, dto.token);
  }

  @Public()
  @SkipCsrf()
  @Get('me')
  @ApiOperation({
    summary:
      'Current session identity. Accepts a live access token, or a valid unrevoked refresh token so the server-rendered dashboard gates can still identify a session after the short-lived access token expires.',
  })
  async me(@Req() req: Request) {
    const userId = await this.auth.resolveSessionUserId(req.cookies ?? {});
    return this.auth.me(userId);
  }
}

export function clientIp(req: Request): string {
  const xf = req.headers['x-forwarded-for'];
  if (typeof xf === 'string') return xf.split(',')[0].trim();
  return req.ip ?? req.socket.remoteAddress ?? '0.0.0.0';
}
