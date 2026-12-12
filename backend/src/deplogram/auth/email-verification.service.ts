import { HttpException, HttpStatus, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { createHmac, randomInt } from 'node:crypto';
import { EmailService } from '../../email.service.js';
import { DatabaseService } from '../database/database.service.js';
import type { Viewer } from '../types.js';

@Injectable()
export class EmailVerificationService {
  constructor(private readonly db: DatabaseService, private readonly email: EmailService) {}

  async send(user: Viewer) {
    const users = this.db.getCollection('users');
    const code = String(randomInt(1_000_000)).padStart(6, '0');
    const now = Date.now();
    const verification = {
      hash: this.hash(user.id, code),
      sentAt: new Date(now),
      expiresAt: new Date(now + 5 * 60_000),
      attempts: 0,
    };
    const updated = await users.updateOne(
      { id: user.id, 'emailVerification.sentAt': { $not: { $gt: new Date(now - 60_000) } } },
      { $set: { emailVerification: verification } },
    );
    if (!updated.matchedCount) {
      throw new HttpException('Wait one minute before requesting another code.', HttpStatus.TOO_MANY_REQUESTS);
    }
    try {
      await this.email.sendTransactionalEmail(user.email, 'Verify your Deplogram email', `<p>Your verification code is <strong>${code}</strong>. It expires in five minutes.</p>`);
    } catch {
      await users.updateOne(
        { id: user.id, 'emailVerification.hash': verification.hash },
        { $unset: { emailVerification: '' } },
      );
      throw new ServiceUnavailableException('Could not send the verification email. Try again shortly.');
    }
    return { message: 'Verification code sent.' };
  }

  async verify(user: Viewer, code: unknown) {
    if (typeof code !== 'string' || !/^\d{6}$/.test(code)) return { valid: false };
    const now = new Date();
    const users = this.db.getCollection('users');
    const active = {
      id: user.id,
      'emailVerification.expiresAt': { $gt: now },
      'emailVerification.attempts': { $lt: 5 },
    };
    const result = await users.updateOne(
      { ...active, 'emailVerification.hash': this.hash(user.id, code) },
      { $set: { emailVerifiedAt: now }, $unset: { emailVerification: '' } },
    );
    if (result.modifiedCount) return { valid: true };
    await users.updateOne(active, { $inc: { 'emailVerification.attempts': 1 } });
    return { valid: false };
  }

  private hash(userId: string, code: string) {
    const secret = process.env.JWT_SECRET;
    if (!secret) throw new ServiceUnavailableException('Email verification is unavailable.');
    return createHmac('sha256', secret).update(`email-verification:${userId}:${code}`).digest('hex');
  }
}
