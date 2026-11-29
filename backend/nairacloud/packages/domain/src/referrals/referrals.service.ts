import { Injectable, Logger } from '@nestjs/common';
import { REFERRAL_BONUS_NGN, REFERRAL_CODE_LENGTH } from '@nairacloud/common';
import {
  ReferralHistoryModel,
  ReferralModel,
  ReferralStatus,
  UserModel,
} from '@nairacloud/mongoose';
import { NotificationsService } from '../notifications/notifications.service';
import { randomBytes } from 'crypto';

@Injectable()
export class ReferralService {
  private readonly logger = new Logger(ReferralService.name);

  constructor(private readonly notifications: NotificationsService) {}

  async getReferralStats(userId: string) {
    const user = await UserModel.findOne({ _id: userId });
    if (!user) {
      throw new Error('User not found');
    }

    let referral = await ReferralModel.findOne({ userId });
    if (!referral) {
      referral = await this.createReferral(user.id);
    }

    const totalSignups = await UserModel.countDocuments({ referredByUserId: user.id });

    const paidCount = await ReferralHistoryModel.countDocuments({
      referralId: referral.id,
      status: ReferralStatus.PAID_OUT,
    });

    const conversionRate = totalSignups > 0 ? Math.round((paidCount / totalSignups) * 100) : 0;

    const history = await ReferralHistoryModel.find({ referralId: referral.id })
      .sort({ createdAt: -1 })
      .limit(50);

    const formattedHistory = history.map((h) => ({
      id: h.id,
      user: maskEmail(h.email ?? ''),
      status: formatStatus(h.status),
      amount: h.amount,
      date: h.createdAt.toISOString(),
      paidAt: h.paidAt ? h.paidAt.toISOString() : null,
    }));

    return {
      referralCode: referral.code,
      // Sent so the dashboard copy never drifts from the configured reward.
      bonusNgn: REFERRAL_BONUS_NGN,
      stats: {
        totalSignups,
        conversionRate,
        totalEarned: referral.totalEarned,
      },
      history: formattedHistory,
    };
  }

  private async createReferral(userId: string) {
    const code = await this.generateUniqueCode();
    return ReferralModel.create({ userId, code });
  }

  private async generateUniqueCode(): Promise<string> {
    const pool = 'abcdefghijklmnopqrstuvwxyz0123456789';
    for (let attempt = 0; attempt < 5; attempt++) {
      const bytes = randomBytes(REFERRAL_CODE_LENGTH);
      let code = '';
      for (let i = 0; i < REFERRAL_CODE_LENGTH; i++) {
        code += pool[bytes[i] % pool.length];
      }
      const exists = await ReferralModel.findOne({ code });
      if (!exists) return code;
    }
    // Fallback: use randomBytes directly as hex
    return randomBytes(4).toString('hex');
  }

  async validateReferralCode(code: string) {
    const referral = await ReferralModel.findOne({ code });
    if (!referral) return null;
    const user = await UserModel.findOne({ _id: referral.userId });
    return {
      ...referral.toJSON(),
      user: user ? { id: user.id, email: user.email, name: user.name ?? null } : null,
    };
  }

  async processReferralSignup(userId: string, referralCode?: string) {
    if (!referralCode) return;

    const referral = await ReferralModel.findOne({ code: referralCode });
    if (!referral || referral.userId === userId) return;

    const referredUser = await UserModel.findOne({ _id: userId });
    if (!referredUser) return;

    await UserModel.updateOne({ _id: userId }, { $set: { referredByUserId: referral.userId } });

    await ReferralModel.updateOne({ _id: referral.id }, { $inc: { totalSignups: 1 } });
    await ReferralHistoryModel.create({
      referralId: referral.id,
      referredId: userId,
      email: referredUser.email,
      amount: REFERRAL_BONUS_NGN,
      status: ReferralStatus.PENDING,
    });

    await this.notifications.enqueueInApp(
      referral.userId,
      'referral.signup',
      'New referral signup!',
      `Someone signed up using your referral code. You earn ₦${REFERRAL_BONUS_NGN.toLocaleString(
        'en-NG',
      )} once they deploy their first paid instance.`,
      { referralCode },
    );
  }

  /**
   * Releases the referrer's reward after the referred customer has actually
   * bought from us — their first paid instance purchase (a confirmed Paystack
   * charge). Signing up alone pays nothing.
   *
   * The PENDING -> PAID_OUT flip is the idempotency gate: two purchases racing
   * (or a replayed webhook) can only claim the row once.
   *
   * Total by design: a referral-side failure is logged and swallowed so it can
   * never fail the buyer's purchase, which has already been paid for.
   */
  async rewardOnFirstPurchase(buyerUserId: string) {
    try {
      await this.payReferrer(buyerUserId);
    } catch (err) {
      this.logger.error(
        `referral reward for buyer ${buyerUserId} failed: ${
          err instanceof Error ? err.message : err
        }`,
      );
    }
  }

  private async payReferrer(buyerUserId: string) {
    const entry = await ReferralHistoryModel.findOneAndUpdate(
      { referredId: buyerUserId, status: ReferralStatus.PENDING },
      {
        $set: {
          status: ReferralStatus.PAID_OUT,
          amount: REFERRAL_BONUS_NGN,
          paidAt: new Date(),
        },
      },
      { new: true },
    );
    if (!entry) return; // not a referred customer, or already rewarded

    const referral = await ReferralModel.findOne({ _id: entry.referralId });
    if (!referral) {
      this.logger.error(`referral ${entry.referralId} missing for history ${entry.id}`);
      await this.releaseClaim(entry.id);
      return;
    }

    await ReferralModel.updateOne(
      { _id: referral.id },
      { $inc: { totalEarned: REFERRAL_BONUS_NGN } },
    );

    await this.notifications.enqueueInApp(
      referral.userId,
      'referral.reward',
      `Referral reward: ₦${REFERRAL_BONUS_NGN.toLocaleString('en-NG')}`,
      `${
        entry.email ? maskEmail(entry.email) : 'Your referral'
      } deployed their first instance. Your referral reward is confirmed.`,
      { referralCode: referral.code },
    );
  }

  /** Hands a claimed row back so a later purchase can retry the payout. */
  private async releaseClaim(historyId: string) {
    await ReferralHistoryModel.updateOne(
      { _id: historyId, status: ReferralStatus.PAID_OUT },
      { $set: { status: ReferralStatus.PENDING, paidAt: null } },
    );
  }
}

function maskEmail(email: string): string {
  if (!email) return '';
  const [local, domain] = email.split('@');
  if (!local || !domain) return email;
  const masked = local.length > 2 ? `${local.slice(0, 2)}***` : `${local[0]}***`;
  return `${masked}@${domain}`;
}

function formatStatus(status: string): string {
  if (status === 'PAID_OUT') return 'Paid Out';
  if (status === 'PENDING') return 'Awaiting purchase';
  return status.charAt(0).toUpperCase() + status.slice(1).toLowerCase();
}
