import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import * as argon2 from 'argon2';
import Redis from 'ioredis';
import {
  AppError,
  LOGIN_LOCK_SECONDS,
  LOGIN_MAX_ATTEMPTS,
  OTP_MAX_ATTEMPTS,
  OTP_TTL_SECONDS,
  REDIS_KEYS,
  generateMfaSecret,
  mfaOtpAuthUri,
  randomToken,
  sha256,
  verifyTotpCode,
  type AuthenticatedUser,
  type JwtPayload,
} from '@nairacloud/common';
import {
  MongooseService,
  NotificationSettingsModel,
  OrganizationMemberModel,
  OrganizationModel,
  RefreshTokenModel,
  Role,
  SshKeyModel,
  UserModel,
  UserStatus,
} from '@nairacloud/mongoose';
import { injectRedis } from '../redis/redis.module';
import { MailService } from '../mail/mail.service';
import { verifyEmailUrl, newSignupEmail, passwordResetEmail } from '../mail/templates';
import { ReferralService } from '../referrals/referrals.service';
import { LegalAcceptanceService } from '../legal-acceptance/legal-acceptance.service';
import { CookieConsentService } from '../cookie-consent/cookie-consent.service';
import type { SignupDto } from './dto/auth.dto';
import { GoogleAuthService } from './google-auth.service';
import type { GoogleUserInfo } from './google-auth.service';

const ARGON_OPTS: argon2.Options = { type: argon2.argon2id, memoryCost: 19456, timeCost: 2 };

/**
 * How long a refresh token revoked *by rotation* may still be presented before
 * it is treated as stolen. Covers two tabs refreshing in the same instant; it
 * never applies to logout / password-change revocations.
 */
const REFRESH_REUSE_GRACE_MS = 30_000;

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private readonly db: MongooseService,
    private readonly jwt: JwtService,
    private readonly config: ConfigService,
    private readonly mail: MailService,
    private readonly referrals: ReferralService,
    private readonly legalAcceptance: LegalAcceptanceService,
    private readonly cookieConsent: CookieConsentService,
    private readonly googleAuth: GoogleAuthService,
    @injectRedis() private readonly redis: Redis,
  ) {}

  async signup(
    dto: SignupDto,
    ip: string,
    legalAcceptances?: Array<{ documentType: string; version: string }>,
  ) {
    const email = dto.email.toLowerCase().trim();
    const signupKey = REDIS_KEYS.signupIp(ip);
    const hits = await this.redis.incr(signupKey);
    if (hits === 1) await this.redis.expire(signupKey, 3600);
    if (hits > 5) {
      throw new AppError('RATE_LIMITED', 'Too many signups from this IP', 429);
    }

    if (!legalAcceptances || legalAcceptances.length === 0) {
      throw new AppError(
        'LEGAL_ACCEPTANCE_REQUIRED',
        'Acceptance of Terms of Use and Privacy Policy is required',
        400,
      );
    }

    const requiredDocs = ['terms', 'privacy'];
    for (const required of requiredDocs) {
      const accepted = legalAcceptances.find((a) => a.documentType === required);
      if (!accepted) {
        throw new AppError(
          'LEGAL_ACCEPTANCE_REQUIRED',
          `Acceptance of ${required} is required`,
          400,
        );
      }
    }

    const passwordHash = await argon2.hash(dto.password, ARGON_OPTS);
    let userId = '';
    await this.db.withTransaction(async (session) => {
      const [created] = await UserModel.create(
        [
          {
            email,
            passwordHash,
            name: dto.name,
            role: Role.CUSTOMER,
            status: UserStatus.PENDING_VERIFICATION,
          },
        ],
        { session },
      );
      userId = created.id;
      await NotificationSettingsModel.create([{ userId: created.id }], { session });
      const [org] = await OrganizationModel.create(
        [{ name: `${dto.name ?? email.split('@')[0]}'s workspace`, ownerId: created.id }],
        { session },
      );
      await OrganizationMemberModel.create(
        [{ organizationId: org.id, userId: created.id, role: 'owner' }],
        { session },
      );
    });
    const user = await UserModel.findOne({ _id: userId });

    await this.legalAcceptance.acceptMultiple(userId, legalAcceptances as any, 'signup', ip);

    // Store verification token then send mail in the background so signup returns quickly.
    await this.issueAndSendVerificationToken(user.email, user.name, { waitForMail: false });

    // Notify admin of new signup (fire and forget — never blocks the customer flow).
    const adminEmail = this.config.get<string>('ADMIN_EMAIL');
    if (adminEmail) {
      void this.mail
        .send({
          to: adminEmail,
          ...newSignupEmail({
            name: user.name,
            email: user.email,
            createdAt: user.createdAt,
            orgName: `${dto.name ?? email.split('@')[0]}'s workspace`,
          }),
        })
        .catch((err) => {
          const msg = err instanceof Error ? err.message : String(err);
          this.logger.warn(`admin signup notification failed for ${email}: ${msg}`);
        });
    }

    if (dto.referralCode) {
      void this.referrals.processReferralSignup(user.id, dto.referralCode).catch((err) => {
        const msg = err instanceof Error ? err.message : String(err);
        this.logger.warn(`referral signup side-effect failed: ${msg}`);
      });
    }

    return { message: 'Check your email for a verification link.' };
  }

  async verifyEmail(input: { token?: string }, ip: string, userAgent?: string) {
    if (!input.token) {
      throw new AppError('OTP_INVALID', 'Verification token is required', 400);
    }

    // Link flow: the token maps back to the address it was issued for.
    const key = REDIS_KEYS.emailVerify(input.token);
    const stored = await this.redis.get(key);
    if (!stored) {
      throw new AppError(
        'OTP_EXPIRED',
        'Verification link expired or invalid. Request a new one.',
        400,
      );
    }
    const email = stored;
    const keysToDelete: string[] = [key];

    const user = await UserModel.findOne({ email });
    if (!user) throw new AppError('NOT_FOUND', 'Account not found', 404);
    if (user.status === UserStatus.SUSPENDED || user.status === UserStatus.TERMINATED) {
      throw new AppError('ACCOUNT_SUSPENDED', 'Account is suspended', 403);
    }

    await UserModel.updateOne(
      { _id: user.id },
      {
        $set: {
          emailVerifiedAt: new Date(),
          status: UserStatus.ACTIVE,
          lastLoginAt: new Date(),
          lastLoginIp: ip,
        },
      },
    );
    const updated = await UserModel.findOne({ _id: user.id });
    await this.redis.del(...keysToDelete);

    await this.cookieConsent.mergeSessionToUser(email, updated.id);

    const pendingLegal = await this.legalAcceptance.getPendingAcceptances(updated.id);
    const hasPendingLegal = pendingLegal.length > 0;

    const [org, sshKeyCount] = await Promise.all([
      OrganizationMemberModel.findOne({ userId: user.id }).sort({ createdAt: 1 }),
      SshKeyModel.countDocuments({ userId: user.id }),
    ]);
    const orgId = org?.organizationId ?? '';
    const onboardingComplete = updated.role !== Role.CUSTOMER || sshKeyCount > 0;
    const requiresMfa = updated.twoFactorEnabled === true;
    const tokens = await this.issueTokens(
      {
        id: updated.id,
        email: updated.email,
        role: updated.role,
        orgId,
      },
      ip,
      userAgent,
      { mfa: !requiresMfa },
    );

    return {
      message: 'Email verified. You can continue.',
      user: { ...this.safeUser(updated, orgId), onboardingComplete },
      pendingLegalAcceptances: pendingLegal,
      hasPendingLegal,
      mfaRequired: requiresMfa,
      onboardingComplete,
      ...tokens,
    };
  }

  async resendVerification(emailRaw: string) {
    const email = emailRaw.toLowerCase().trim();
    const user = await UserModel.findOne({ email });
    if (!user || user.emailVerifiedAt) {
      return { message: 'If the account exists and is unverified, a verification link was sent.' };
    }
    await this.issueAndSendVerificationToken(user.email, user.name, { waitForMail: false });
    return { message: 'If the account exists and is unverified, a verification link was sent.' };
  }

  async login(emailRaw: string, password: string, ip: string, userAgent?: string) {
    const email = emailRaw.toLowerCase().trim();
    await this.assertNotLocked(email, ip);

    const user = await UserModel.findOne({ email });
    const hasPasswordHash = !!user?.passwordHash;
    const ok = hasPasswordHash ? await argon2.verify(user.passwordHash, password) : false;
    if (!user || !ok) {
      await this.recordFailedLogin(email, ip);
      throw new AppError('INVALID_CREDENTIALS', 'Invalid email or password', 401);
    }
    if (user.status === UserStatus.PENDING_VERIFICATION) {
      // Keep password sign-in on the same verification flow as Google sign-up.
      // A fresh link means users do not have to find the original email or use
      // a separate resend screen after an interrupted signup.
      await this.issueAndSendVerificationToken(user.email, user.name, { waitForMail: false });
      throw new AppError('EMAIL_UNVERIFIED', 'Verify your email before logging in', 403);
    }
    if (
      user.status === UserStatus.SUSPENDED ||
      user.status === UserStatus.DELETED ||
      user.status === UserStatus.TERMINATED
    ) {
      throw new AppError('ACCOUNT_SUSPENDED', 'Account is not active', 403);
    }

    await this.clearLoginAttempts(email, ip);

    const requiresMfa = user.twoFactorEnabled === true;
    const [, , pendingLegal, org, sshKeyCount] = await Promise.all([
      UserModel.updateOne({ _id: user.id }, { $set: { lastLoginAt: new Date(), lastLoginIp: ip } }),
      this.cookieConsent.mergeSessionToUser(email, user.id).catch((err) => {
        const msg = err instanceof Error ? err.message : String(err);
        this.logger.warn(`cookie consent merge failed: ${msg}`);
      }),
      this.legalAcceptance.getPendingAcceptances(user.id),
      OrganizationMemberModel.findOne({ userId: user.id }).sort({ createdAt: 1 }),
      SshKeyModel.countDocuments({ userId: user.id }),
    ]);

    const tokens = await this.issueTokens(
      {
        id: user.id,
        email: user.email,
        role: user.role,
        orgId: org?.organizationId ?? '',
      },
      ip,
      userAgent,
      { mfa: !requiresMfa },
    );

    const onboardingComplete = user.role !== Role.CUSTOMER || sshKeyCount > 0;
    return {
      user: { ...this.safeUser(user, org?.organizationId ?? ''), onboardingComplete },
      pendingLegalAcceptances: pendingLegal,
      hasPendingLegal: pendingLegal.length > 0,
      mfaRequired: requiresMfa,
      onboardingComplete,
      ...tokens,
    };
  }

  async googleLogin(info: GoogleUserInfo, ip: string, userAgent?: string) {
    // Find existing user by Google ID, then by email (account linking).
    let user = await UserModel.findOne({ googleId: info.sub });
    if (!user && info.email) {
      user = await UserModel.findOne({ email: info.email.toLowerCase().trim() });
    }

    const isNew = !user;
    if (
      user &&
      (user.status === UserStatus.SUSPENDED ||
        user.status === UserStatus.DELETED ||
        user.status === UserStatus.TERMINATED)
    ) {
      throw new AppError('ACCOUNT_SUSPENDED', 'Account is not active', 403);
    }

    // New Google users are created as PENDING_VERIFICATION and must verify
    // their email before a session is issued.
    let needsVerification = false;
    if (isNew) {
      const email = info.email.toLowerCase().trim();
      const orgName = `${info.name ?? email.split('@')[0]}'s workspace`;
      let userId = '';
      await this.db.withTransaction(async (session) => {
        const [created] = await UserModel.create(
          [
            {
              email,
              name: info.name,
              avatarUrl: info.picture,
              googleId: info.sub,
              role: Role.CUSTOMER,
              status: UserStatus.PENDING_VERIFICATION,
              emailVerifiedAt: undefined,
              passwordHash: undefined,
            },
          ],
          { session },
        );
        userId = created.id;
        await NotificationSettingsModel.create([{ userId: created.id }], { session });
        const [org] = await OrganizationModel.create([{ name: orgName, ownerId: created.id }], {
          session,
        });
        await OrganizationMemberModel.create(
          [{ organizationId: org.id, userId: created.id, role: 'owner' }],
          { session },
        );
      });
      user = await UserModel.findOne({ _id: userId });
      needsVerification = true;
    } else {
      // Update Google profile fields on existing account. Never auto-activate
      // from Google's claim, and never wipe verification from an ACTIVE account.
      const wasUnverified = user.status === UserStatus.PENDING_VERIFICATION;
      await UserModel.updateOne(
        { _id: user.id },
        {
          $set: {
            googleId: info.sub,
            avatarUrl: info.picture ?? user.avatarUrl,
            name: info.name ?? user.name,
            ...(wasUnverified ? { status: UserStatus.PENDING_VERIFICATION } : {}),
          },
        },
      );
      user = await UserModel.findOne({ _id: user.id });
      needsVerification = wasUnverified;
    }

    const org = await OrganizationMemberModel.findOne({ userId: user.id }).sort({ createdAt: 1 });
    const orgId = org?.organizationId ?? '';

    // Unverified accounts get the verification link and NO session. Issuing
    // tokens/cookies here would let them bypass verification entirely.
    if (needsVerification) {
      await this.issueAndSendVerificationToken(user.email, user.name, { waitForMail: false });
      return {
        user: this.safeUser(user, orgId),
        pendingLegalAcceptances: [],
        hasPendingLegal: false,
        mfaRequired: false,
        onboardingComplete: false,
        isNew,
        needsVerification: true as const,
      };
    }

    const tokens = await this.issueTokens(
      { id: user.id, email: user.email, role: user.role, orgId },
      ip,
      userAgent,
      { mfa: false },
    );

    const sshKeyCount = await SshKeyModel.countDocuments({ userId: user.id });
    const onboardingComplete = user.role !== Role.CUSTOMER || sshKeyCount > 0;

    return {
      user: { ...this.safeUser(user, orgId), onboardingComplete },
      pendingLegalAcceptances: [],
      hasPendingLegal: false,
      mfaRequired: false,
      onboardingComplete,
      isNew,
      needsVerification: false as const,
      ...tokens,
    };
  }

  async logout(refreshToken: string | undefined) {
    if (refreshToken) {
      await RefreshTokenModel.updateMany(
        { hashedToken: sha256(refreshToken), revokedAt: null },
        { $set: { revokedAt: new Date() } },
      );
    }
    return { message: 'Logged out' };
  }

  /**
   * Resolve the caller's identity for the server-side session gate
   * (`GET /v1/auth/me`).
   *
   * Access tokens are short-lived by design, and the server components that
   * gate /dashboard (Next middleware + dashboard layout) cannot rotate cookies,
   * so a live access token cannot be the only accepted credential or every
   * session is killed when the JWT expires. We therefore also accept a valid,
   * *unrevoked* refresh token. That grants no capability the holder did not
   * already have — anyone with the refresh cookie can call
   * `POST /v1/auth/refresh` and mint an access token — and revocation still
   * holds because the refresh-token row is checked on every call.
   */
  async resolveSessionUserId(cookies: Record<string, string | undefined>): Promise<string> {
    const accessName = this.config.get<string>('COOKIE_ACCESS', 'nc_access');
    const refreshName = this.config.get<string>('COOKIE_REFRESH', 'nc_refresh');

    const access = cookies?.[accessName];
    if (access) {
      try {
        const payload = await this.jwt.verifyAsync<JwtPayload>(access, {
          secret: this.config.getOrThrow('JWT_ACCESS_SECRET'),
        });
        if (payload.typ === 'access' && payload.status === UserStatus.ACTIVE) return payload.sub;
      } catch {
        // Expired/invalid access token — fall through to the refresh cookie.
      }
    }

    const refresh = cookies?.[refreshName];
    if (!refresh) throw new AppError('UNAUTHORIZED', 'Unauthorized', 401);
    let payload: JwtPayload;
    try {
      payload = await this.jwt.verifyAsync<JwtPayload>(refresh, {
        secret: this.config.getOrThrow('JWT_REFRESH_SECRET'),
      });
    } catch {
      throw new AppError('UNAUTHORIZED', 'Unauthorized', 401);
    }
    if (payload.typ !== 'refresh') throw new AppError('UNAUTHORIZED', 'Unauthorized', 401);

    const stored = await RefreshTokenModel.findOne({ hashedToken: sha256(refresh) });
    if (!stored || stored.revokedAt || stored.expiresAt < new Date()) {
      throw new AppError('UNAUTHORIZED', 'Unauthorized', 401);
    }
    const user = await UserModel.findOne({ _id: payload.sub });
    if (!user || user.status !== UserStatus.ACTIVE) {
      throw new AppError('UNAUTHORIZED', 'Unauthorized', 401);
    }
    return user.id;
  }

  async refresh(refreshToken: string, ip: string, userAgent?: string) {
    if (!refreshToken) {
      throw new AppError('UNAUTHORIZED', 'Missing refresh token', 401);
    }
    let payload: JwtPayload;
    try {
      payload = await this.jwt.verifyAsync<JwtPayload>(refreshToken, {
        secret: this.config.getOrThrow('JWT_REFRESH_SECRET'),
      });
    } catch {
      throw new AppError('UNAUTHORIZED', 'Invalid refresh token', 401);
    }
    if (payload.typ !== 'refresh') {
      throw new AppError('UNAUTHORIZED', 'Invalid token type', 401);
    }
    const stored = await RefreshTokenModel.findOne({ hashedToken: sha256(refreshToken) });
    if (!stored || stored.expiresAt < new Date()) {
      throw new AppError('UNAUTHORIZED', 'Refresh token revoked', 401);
    }
    if (stored.revokedAt) {
      // Rotation is single-use, but two tabs (or a navigation racing a poll) can
      // present the same token in the same instant. A token revoked *by
      // rotation* seconds ago is a benign race, so re-issue instead of failing.
      // Tokens revoked by logout / password change carry no rotatedAt, so those
      // stay instantly invalid.
      const rotatedAgo = stored.rotatedAt ? Date.now() - stored.rotatedAt.getTime() : Infinity;
      const benignRace = Boolean(stored.rotatedAt) && rotatedAgo <= REFRESH_REUSE_GRACE_MS;
      if (!benignRace) {
        throw new AppError('UNAUTHORIZED', 'Refresh token revoked', 401);
      }
    } else {
      await RefreshTokenModel.updateOne(
        { _id: stored.id },
        { $set: { revokedAt: new Date(), rotatedAt: new Date() } },
      );
    }
    const user = await UserModel.findOne({ _id: payload.sub });
    if (!user || user.status !== UserStatus.ACTIVE) {
      throw new AppError('UNAUTHORIZED', 'Account is not active', 401);
    }
    return this.issueTokens(
      { id: user.id, email: user.email, role: user.role, orgId: payload.orgId },
      ip,
      userAgent,
      { mfa: payload.mfa === true },
    );
  }

  async forgotPassword(emailRaw: string) {
    try {
      const email = emailRaw?.toLowerCase()?.trim() ?? '';
      if (!email) {
        return { message: 'If an account exists, a reset link was sent.' };
      }
      const user = await UserModel.findOne({ email });
      if (user && user.status === UserStatus.ACTIVE) {
        const token = randomToken(32);
        try {
          await this.redis.set(REDIS_KEYS.passwordReset(token), user.id, 'EX', 30 * 60);
        } catch (redisErr) {
          this.logger.error(`Redis error in forgotPassword: ${redisErr}`);
        }
        const url = `${this.config.get('FRONTEND_URL')}/reset-password?token=${token}`;
        const tpl = passwordResetEmail(url);
        try {
          await this.mail.send({ to: user.email, ...tpl });
        } catch (mailErr) {
          this.logger.error(`Mail send error in forgotPassword: ${mailErr}`);
        }
      }
    } catch (err) {
      this.logger.error(`forgotPassword error: ${err}`);
    }
    return { message: 'If an account exists, a reset link was sent.' };
  }

  async resetPassword(token: string, password: string) {
    const userId = await this.redis.get(REDIS_KEYS.passwordReset(token));
    if (!userId) {
      throw new AppError('RESET_EXPIRED', 'Reset link is invalid or expired', 400);
    }
    const passwordHash = await argon2.hash(password, ARGON_OPTS);
    await Promise.all([
      UserModel.updateOne({ _id: userId }, { $set: { passwordHash } }),
      RefreshTokenModel.updateMany(
        { userId, revokedAt: null },
        { $set: { revokedAt: new Date() } },
      ),
    ]);
    await this.redis.del(REDIS_KEYS.passwordReset(token));
    return { message: 'Password updated. You can now log in.' };
  }

  async me(userId: string) {
    const user = await UserModel.findOne({ _id: userId });
    if (!user) throw new AppError('NOT_FOUND', 'User not found', 404);
    const [members, sshKeyCount] = await Promise.all([
      OrganizationMemberModel.find({ userId }).sort({ createdAt: 1 }),
      SshKeyModel.countDocuments({ userId }),
    ]);
    const orgIds = members.map((m) => m.organizationId);
    const orgs = await OrganizationModel.find({ _id: { $in: orgIds } });
    const orgById = new Map(orgs.map((o) => [o.id, o]));
    const organizations = members.map((m) => ({
      organizationId: m.organizationId,
      organization: orgById.get(m.organizationId),
    }));
    const orgId = organizations[0]?.organizationId ?? '';
    // Customers with an SSH key (or non-customers) skip the post-login wizard
    // even when the browser lost the nc_onboarded cookie.
    const onboardingComplete = user.role !== Role.CUSTOMER || sshKeyCount > 0;
    return { ...this.safeUser(user, orgId), onboardingComplete };
  }

  async changePassword(userId: string, current: string, next: string) {
    const user = await UserModel.findOne({ _id: userId });
    if (!user) throw new AppError('NOT_FOUND', 'User not found', 404);
    const ok = await argon2.verify(user.passwordHash, current);
    if (!ok) throw new AppError('INVALID_CREDENTIALS', 'Current password is wrong', 400);
    const passwordHash = await argon2.hash(next, ARGON_OPTS);
    await UserModel.updateOne({ _id: userId }, { $set: { passwordHash } });
    await RefreshTokenModel.updateMany(
      { userId, revokedAt: null },
      { $set: { revokedAt: new Date() } },
    );
    return { message: 'Password updated' };
  }

  // ── MFA (TOTP) ───────────────────────────────────────────────────────────

  /** Start TOTP enrollment: generate a fresh secret (stored unconfirmed) + otpauth URI. */
  async mfaSetup(userId: string) {
    const secret = generateMfaSecret();
    const user = await UserModel.findOne({ _id: userId });
    if (!user) throw new AppError('NOT_FOUND', 'User not found', 404);
    await UserModel.updateOne(
      { _id: userId },
      { $set: { twoFactorSecret: secret, twoFactorEnabled: false } },
    );
    const label = encodeURIComponent(user.email);
    return { secret, uri: mfaOtpAuthUri(secret, label) };
  }

  /** Confirm a TOTP secret and activate 2FA for the account. */
  async mfaEnable(userId: string, token: string) {
    const user = await UserModel.findOne({ _id: userId });
    if (!user) throw new AppError('NOT_FOUND', 'User not found', 404);
    if (!user.twoFactorSecret) {
      throw new AppError('MFA_NOT_SETUP', 'Call /auth/mfa/setup first', 400);
    }
    if (!verifyTotpCode(user.twoFactorSecret, token)) {
      throw new AppError('MFA_INVALID', 'Invalid verification code', 400);
    }
    await UserModel.updateOne({ _id: userId }, { $set: { twoFactorEnabled: true } });
    return { message: 'Two-factor authentication enabled' };
  }

  /** Complete the post-login MFA challenge: re-issue session tokens with mfa=true. */
  async verifyMfaChallenge(userId: string, token: string, ip?: string, userAgent?: string) {
    const user = await UserModel.findOne({ _id: userId });
    if (!user) throw new AppError('NOT_FOUND', 'User not found', 404);
    if (!user.twoFactorEnabled || !user.twoFactorSecret) {
      throw new AppError('MFA_NOT_ENABLED', 'Two-factor authentication is not enabled', 400);
    }
    const attemptsKey = REDIS_KEYS.mfaAttempts(userId);
    const attempts = await this.redis.incr(attemptsKey);
    if (attempts === 1) await this.redis.expire(attemptsKey, OTP_TTL_SECONDS);
    if (attempts > OTP_MAX_ATTEMPTS) {
      throw new AppError('MFA_LOCKED', 'Too many MFA attempts. Try again later.', 429);
    }
    if (!verifyTotpCode(user.twoFactorSecret, token)) {
      throw new AppError('MFA_INVALID', 'Invalid verification code', 400);
    }
    await this.redis.del(attemptsKey);
    const org =
      (await OrganizationMemberModel.findOne({ userId: user.id }).sort({ createdAt: 1 })) ?? null;
    return this.issueTokens(
      {
        id: user.id,
        email: user.email,
        role: user.role,
        orgId: org?.organizationId ?? '',
      },
      ip,
      userAgent,
      { mfa: true },
    );
  }

  /** Disable 2FA (requires a valid current TOTP token). */
  async mfaDisable(userId: string, token: string) {
    const user = await UserModel.findOne({ _id: userId });
    if (!user) throw new AppError('NOT_FOUND', 'User not found', 404);
    if (!user.twoFactorEnabled || !user.twoFactorSecret) {
      throw new AppError('MFA_NOT_ENABLED', 'Two-factor authentication is not enabled', 400);
    }
    if (!verifyTotpCode(user.twoFactorSecret, token)) {
      throw new AppError('MFA_INVALID', 'Invalid verification code', 400);
    }
    await UserModel.updateOne(
      { _id: userId },
      { $set: { twoFactorEnabled: false, twoFactorSecret: undefined } },
    );
    return { message: 'Two-factor authentication disabled' };
  }

  async issueTokens(
    user: { id: string; email: string; role: Role; orgId: string },
    ip?: string,
    userAgent?: string,
    opts?: { mfa?: boolean },
  ) {
    const mfa = opts?.mfa === true;
    const accessPayload: JwtPayload = {
      sub: user.id,
      email: user.email,
      role: user.role,
      orgId: user.orgId,
      typ: 'access',
      status: UserStatus.ACTIVE,
      mfa,
    };
    const refreshPayload: JwtPayload = { ...accessPayload, typ: 'refresh' };
    const access = await this.jwt.signAsync(accessPayload, {
      secret: this.config.getOrThrow('JWT_ACCESS_SECRET'),
      expiresIn: this.config.get('JWT_ACCESS_TTL', '15m'),
    });
    const refresh = await this.jwt.signAsync(refreshPayload, {
      secret: this.config.getOrThrow('JWT_REFRESH_SECRET'),
      expiresIn: this.config.get('JWT_REFRESH_TTL', '7d'),
    });
    const csrf = randomToken(24);
    await RefreshTokenModel.create({
      userId: user.id,
      hashedToken: sha256(refresh),
      expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
      ip,
      userAgent,
    });
    return { access, refresh, csrf };
  }

  toAuthenticated(payload: JwtPayload): AuthenticatedUser | null {
    // Only ACTIVE accounts may hold a session. Tokens issued before this claim
    // existed have no status and are rejected so the client refreshes (which
    // re-checks the DB) instead of using an unverified legacy token.
    if (payload.status !== UserStatus.ACTIVE) return null;
    return {
      id: payload.sub,
      email: payload.email,
      role: payload.role,
      orgId: payload.orgId,
      name: null,
      status: payload.status,
      authMethod: 'jwt',
      mfa: payload.mfa === true,
    };
  }

  private async issueAndSendVerificationToken(
    email: string,
    name: string | null,
    opts: { waitForMail?: boolean } = {},
  ) {
    const token = randomToken(32);
    await this.redis.set(REDIS_KEYS.emailVerify(token), email, 'EX', OTP_TTL_SECONDS);
    await this.redis.del(REDIS_KEYS.emailVerifyAttempts(email));
    const frontendBase = (this.config.get<string>('FRONTEND_URL') ?? 'http://localhost:3001')
      .trim()
      .replace(/\/+$/, '');
    const verifyUrl = `${frontendBase}/verify-email?token=${token}`;
    const tpl = verifyEmailUrl(name, token, verifyUrl);
    const send = this.mail.send({ to: email, ...tpl });
    if (opts.waitForMail === false) {
      void send.catch((err) => {
        const msg = err instanceof Error ? err.message : String(err);
        this.logger.error(`Verification email failed for ${email}: ${msg}`);
      });
      return;
    }
    await send;
  }

  private async assertNotLocked(email: string, ip: string) {
    const [e, i] = await this.redis.mget(
      REDIS_KEYS.loginAttemptsEmail(email),
      REDIS_KEYS.loginAttemptsIp(ip),
    );
    if (Number(e ?? 0) >= LOGIN_MAX_ATTEMPTS || Number(i ?? 0) >= LOGIN_MAX_ATTEMPTS * 3) {
      throw new AppError('LOGIN_LOCKED', 'Too many login attempts. Try again later.', 429);
    }
  }

  private async recordFailedLogin(email: string, ip: string) {
    const ek = REDIS_KEYS.loginAttemptsEmail(email);
    const ik = REDIS_KEYS.loginAttemptsIp(ip);
    const e = await this.redis.incr(ek);
    const i = await this.redis.incr(ik);
    if (e === 1) await this.redis.expire(ek, LOGIN_LOCK_SECONDS);
    if (i === 1) await this.redis.expire(ik, LOGIN_LOCK_SECONDS);
  }

  private async clearLoginAttempts(email: string, ip: string) {
    await this.redis.del(REDIS_KEYS.loginAttemptsEmail(email), REDIS_KEYS.loginAttemptsIp(ip));
  }

  private safeUser(
    user: {
      id: string;
      email: string;
      name: string | null;
      role: Role;
      status: UserStatus;
      emailVerifiedAt: Date | null;
      twoFactorEnabled: boolean;
      createdAt: Date;
    },
    orgId: string,
  ) {
    return {
      id: user.id,
      email: user.email,
      name: user.name,
      role: user.role,
      status: user.status,
      orgId,
      emailVerifiedAt: user.emailVerifiedAt,
      twoFactorEnabled: user.twoFactorEnabled,
      createdAt: user.createdAt,
    };
  }
}
