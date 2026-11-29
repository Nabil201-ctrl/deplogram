import { Injectable, Logger } from '@nestjs/common';
import Redis from 'ioredis';
import {
  AppError,
  OTP_MAX_ATTEMPTS,
  OTP_TTL_SECONDS,
  REDIS_KEYS,
  randomOtp,
  randomToken,
  sha256,
} from '@nairacloud/common';
import {
  IdentityVerificationSessionModel,
  UserModel,
  type IdentityVerificationSession,
} from '@nairacloud/mongoose';
import { MongooseService } from '@nairacloud/mongoose';
import { injectRedis } from '../redis/redis.module';
import { MailService } from '../mail/mail.service';
import { identityVerificationEmail } from '../mail/templates';

@Injectable()
export class IdentityVerificationService {
  private readonly logger = new Logger(IdentityVerificationService.name);

  constructor(
    private readonly db: MongooseService,
    @injectRedis() private readonly redis: Redis,
    private readonly mail: MailService,
  ) {}

  async initiate(email: string): Promise<{ ok: boolean; message: string }> {
    const normalizedEmail = email.toLowerCase().trim();
    const attemptsKey = REDIS_KEYS.identityOtpAttempts(normalizedEmail);

    const existingAttempts = await this.redis.get(attemptsKey);
    if (Number(existingAttempts ?? 0) >= OTP_MAX_ATTEMPTS) {
      throw new AppError(
        'IDENTITY_OTP_LOCKED',
        'Too many verification attempts. Please try again later.',
        429,
      );
    }

    const otp = randomOtp(6);
    await this.redis.set(REDIS_KEYS.identityOtp(normalizedEmail), otp, 'EX', OTP_TTL_SECONDS);
    await this.redis.del(attemptsKey);

    const user = (await UserModel.findOne({ email: normalizedEmail }).lean()) as {
      id: string;
      name?: string | null;
    } | null;
    const name = user?.name ?? null;

    try {
      const tpl = identityVerificationEmail(name, otp);
      await this.mail.send({ to: normalizedEmail, ...tpl });
    } catch (err) {
      this.logger.error(
        `Failed to send identity verification OTP to ${normalizedEmail}: ${(err as Error).message}`,
      );
      throw new AppError('IDENTITY_EMAIL_FAILED', 'Failed to send verification code', 500);
    }

    return {
      ok: true,
      message: 'Verification code sent. Please check your email.',
    };
  }

  async verify(email: string, otp: string): Promise<{ sessionId: string; verified: boolean }> {
    const normalizedEmail = email.toLowerCase().trim();
    const otpKey = REDIS_KEYS.identityOtp(normalizedEmail);
    const attemptsKey = REDIS_KEYS.identityOtpAttempts(normalizedEmail);

    const storedOtp = await this.redis.get(otpKey);
    if (!storedOtp) {
      throw new AppError(
        'IDENTITY_OTP_EXPIRED',
        'Verification code expired or not found. Request a new one.',
        400,
      );
    }

    const attempts = Number((await this.redis.get(attemptsKey)) ?? 0);
    if (attempts >= OTP_MAX_ATTEMPTS) {
      await this.redis.del(otpKey);
      throw new AppError(
        'IDENTITY_OTP_LOCKED',
        'Too many verification attempts. Please try again later.',
        429,
      );
    }

    await this.redis.incr(attemptsKey);
    if (attempts === 0) {
      await this.redis.expire(attemptsKey, OTP_TTL_SECONDS);
    }

    if (storedOtp !== otp) {
      throw new AppError('IDENTITY_OTP_INVALID', 'Invalid verification code', 400);
    }

    await this.redis.del(otpKey, attemptsKey);

    const sessionId = randomToken(16);
    const expiresAt = new Date(Date.now() + 60 * 60 * 1000);

    const user = (await UserModel.findOne({ email: normalizedEmail }).lean()) as {
      id: string;
    } | null;
    const session = await IdentityVerificationSessionModel.create({
      email: normalizedEmail,
      sessionId,
      codeHash: sha256(otp),
      status: 'verified',
      userId: user?.id ?? null,
      verifiedAt: new Date(),
      expiresAt,
    });

    await this.redis.set(
      REDIS_KEYS.identitySession(sessionId),
      JSON.stringify({
        email: normalizedEmail,
        userId: user?.id ?? null,
        verifiedAt: new Date().toISOString(),
      }),
      'EX',
      60 * 60,
    );

    return { sessionId: session.sessionId, verified: true };
  }

  async check(
    sessionId: string,
  ): Promise<{ verified: boolean; email?: string; userId?: string | null }> {
    const cached = await this.redis.get(REDIS_KEYS.identitySession(sessionId));
    if (cached) {
      const parsed = JSON.parse(cached);
      return { verified: true, email: parsed.email, userId: parsed.userId };
    }

    const session = (await IdentityVerificationSessionModel.findOne({ sessionId })
      .sort({ createdAt: -1 })
      .lean()) as {
      status: string;
      expiresAt: Date;
      email: string;
      userId?: string | null;
      verifiedAt?: Date | null;
    } | null;
    if (!session) {
      throw new AppError('IDENTITY_SESSION_NOT_FOUND', 'Session not found', 404);
    }
    if (session.status !== 'verified') {
      throw new AppError('IDENTITY_SESSION_INVALID', 'Identity not verified', 403);
    }
    if (session.expiresAt < new Date()) {
      throw new AppError('IDENTITY_SESSION_EXPIRED', 'Verification session expired', 403);
    }

    return { verified: true, email: session.email, userId: session.userId ?? null };
  }

  async checkByEmail(email: string): Promise<{
    verified: boolean;
    email: string;
    userId: string | null;
    verifiedAt: Date | null;
  } | null> {
    const normalizedEmail = email.toLowerCase().trim();
    const session = (await IdentityVerificationSessionModel.findOne({
      email: normalizedEmail,
      status: 'verified',
    })
      .sort({ createdAt: -1 })
      .lean()) as {
      email: string;
      userId?: string | null;
      verifiedAt?: Date | null;
      expiresAt: Date;
    } | null;
    if (!session) {
      return null;
    }
    if (session.expiresAt < new Date()) {
      return {
        verified: false,
        email: session.email,
        userId: session.userId ?? null,
        verifiedAt: session.verifiedAt ?? null,
      };
    }
    return {
      verified: true,
      email: session.email,
      userId: session.userId ?? null,
      verifiedAt: session.verifiedAt ?? null,
    };
  }
}
