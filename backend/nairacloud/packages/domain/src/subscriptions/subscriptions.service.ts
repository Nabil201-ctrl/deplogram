import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { AppError, JOBS, QUEUES, randomToken } from '@nairacloud/common';
import {
  InstanceModel,
  InstanceStatus,
  InvoiceModel,
  MongooseService,
  NodeModel,
  PaymentMethodModel,
  PaymentModel,
  PaymentStatus,
  PlanModel,
  SubscriptionModel,
  UserModel,
} from '@nairacloud/mongoose';
import { PaystackClient } from '../billing/paystack.client';
import { addMonth } from '../billing/billing-dates';
import { nextInvoiceNumber } from '../billing/billing.service';
import { NotificationsService } from '../notifications/notifications.service';
import { UsageService } from '../usage/usage.service';
import { AdapterRegistry } from '@nairacloud/provider-adapter';
import type { PricingLine } from '../pricing/pricing.types';

function invoiceLinesFromQuote(lines: PricingLine[]) {
  return lines.map((line) => ({
    code: line.code,
    label: line.label,
    quantity: line.quantity,
    unit: line.unit,
    unitPriceNgn: line.unitPriceNgn,
    amountNgn: line.amountNgn,
    plan: line.label,
    count: line.quantity,
  }));
}

@Injectable()
export class SubscriptionsService {
  private readonly logger = new Logger(SubscriptionsService.name);

  constructor(
    private readonly db: MongooseService,
    private readonly paystack: PaystackClient,
    private readonly config: ConfigService,
    private readonly notifications: NotificationsService,
    private readonly adapters: AdapterRegistry,
    private readonly usage: UsageService,
    @InjectQueue(QUEUES.PROVISIONING) private readonly provisioning: Queue,
  ) {}

  async listForUser(userId: string) {
    const subs = await SubscriptionModel.find({ userId }).sort({ createdAt: -1 });
    return Promise.all(
      subs.map(async (sub) => {
        const plan = await PlanModel.findOne({ _id: sub.planId });
        const instance = await InstanceModel.findOne({ _id: sub.instanceId }).select({
          id: 1,
          hostname: 1,
          status: 1,
        });
        return {
          ...sub.toJSON(),
          plan: plan?.toJSON() ?? null,
          instance: instance
            ? { id: instance.id, hostname: instance.hostname, status: instance.status }
            : null,
        };
      }),
    );
  }

  async update(
    userId: string,
    id: string,
    dto: { action?: 'cancel' | 'upgrade' | 'downgrade'; planId?: string },
  ) {
    const sub = await SubscriptionModel.findOne({ _id: id, userId });
    if (!sub) throw new AppError('NOT_FOUND', 'Subscription not found', 404);
    if (dto.action === 'cancel') {
      await SubscriptionModel.updateOne(
        { _id: id },
        { $set: { status: 'CANCELLED', cancelledAt: new Date() } },
      );
      return { message: 'Subscription cancelled at period end', id };
    }
    if ((dto.action === 'upgrade' || dto.action === 'downgrade') && dto.planId) {
      const plan = await PlanModel.findOne({ _id: dto.planId });
      if (!plan) throw new AppError('NOT_FOUND', 'Plan not found', 404);
      const oldPlan = await PlanModel.findOne({ _id: sub.planId });
      if (dto.action === 'upgrade' && oldPlan) {
        await this.notifications.planUpgrade({
          userId,
          oldPlanName: oldPlan.name,
          newPlanName: plan.name,
          oldPriceNgn: oldPlan.priceNgn,
          newPriceNgn: plan.priceNgn,
        });
      }
      await SubscriptionModel.updateOne({ _id: id }, { $set: { planId: plan.id } });
      await InstanceModel.updateOne({ _id: sub.instanceId }, { $set: { planId: plan.id } });
      return { message: `Plan changed to ${plan.name}`, plan: plan.toJSON() };
    }
    throw new AppError('BAD_REQUEST', 'Specify action=cancel|upgrade|downgrade', 400);
  }

  async dailySweep(): Promise<{
    charged: number;
    graced: number;
    suspended: number;
    deleted: number;
  }> {
    const now = new Date();
    const due = await SubscriptionModel.find({
      status: 'ACTIVE',
      nextBillingDate: { $lte: now },
    });
    let charged = 0;
    let graced = 0;

    for (const sub of due) {
      const renewal = await this.usage.quoteSubscriptionRenewal(sub);
      if (!renewal) continue;
      const { plan, instance, quote } = renewal;
      const amountNgn = quote.totalNgn;
      const lineItems = invoiceLinesFromQuote(quote.lines);
      // Free plan with no metered overage: skip (same as before metering).
      if (amountNgn <= 0) continue;

      const user = await UserModel.findOne({ _id: sub.userId });

      const pm = await PaymentMethodModel.findOne({
        userId: sub.userId,
        isDefault: true,
      });
      if (!pm || !user) {
        await this.enterGrace(sub, instance);
        graced++;
        continue;
      }

      const reference = `nc_renew_${randomToken(10)}`;
      await PaymentModel.create({
        userId: sub.userId,
        subscriptionId: sub.id,
        instanceId: sub.instanceId,
        reference,
        amountNgn,
        status: PaymentStatus.PENDING,
      });
      try {
        const result = await this.paystack.chargeAuthorization({
          email: user.email,
          amountKobo: Math.round(amountNgn * 100),
          authorizationCode: pm.authorizationCode,
          reference,
        });
        if (result.status && result.data?.status === 'success') {
          await this.db.withTransaction(async (tx) => {
            await PaymentModel.updateOne(
              { reference },
              { $set: { status: PaymentStatus.SUCCESS, rawPayload: result.data as object } },
            ).session(tx);
            const payment = await PaymentModel.findOne({ reference }).session(tx);
            if (!payment) return;
            const invoiceNumber = await nextInvoiceNumber(tx);
            await InvoiceModel.create(
              [
                {
                  userId: sub.userId,
                  subscriptionId: sub.id,
                  paymentId: payment.id,
                  amountNgn,
                  status: 'PAID',
                  dueDate: new Date(),
                  paidAt: new Date(),
                  number: invoiceNumber,
                  lineItems,
                },
              ],
              { session: tx },
            );
            await SubscriptionModel.updateOne(
              { _id: sub.id },
              {
                $set: {
                  nextBillingDate: addMonth(sub.nextBillingDate),
                  status: 'ACTIVE',
                  graceEndsAt: null,
                },
              },
            ).session(tx);
          });
          charged++;
          const pay = await PaymentModel.findOne({ reference }).select({ id: 1 });
          const inv = pay?.id
            ? await InvoiceModel.findOne({ paymentId: pay.id }).select({ number: 1 })
            : null;
          await this.notifications.invoicePaid({
            userId: sub.userId,
            number:
              inv?.number ?? `NC-${String(await InvoiceModel.countDocuments()).padStart(6, '0')}`,
            amountNgn,
            planName: plan.name,
            hostname: instance.hostname,
            paidAt: new Date(),
            dashboardUrl: `${this.config.get('FRONTEND_URL')}/dashboard/billing/invoices`,
          });
        } else {
          await PaymentModel.updateOne({ reference }, { $set: { status: PaymentStatus.FAILED } });
          await this.enterGrace(sub, instance);
          graced++;
        }
      } catch (err) {
        this.logger.error(err);
        await this.enterGrace(sub, instance);
        graced++;
      }
    }

    const expiredGrace = await SubscriptionModel.find({
      status: 'GRACE',
      graceEndsAt: { $lt: now },
    });
    let suspended = 0;
    for (const sub of expiredGrace) {
      const instance = await InstanceModel.findOne({ _id: sub.instanceId });
      await SubscriptionModel.updateOne({ _id: sub.id }, { $set: { status: 'SUSPENDED' } });
      if (!instance) continue;
      await InstanceModel.updateOne(
        { _id: instance.id },
        { $set: { status: InstanceStatus.SUSPENDED } },
      );
      try {
        if (instance.nodeId && instance.providerRef) {
          const node = await NodeModel.findOne({ _id: instance.nodeId });
          if (node) {
            const adapter = this.adapters.forProvider(node.provider, node.id);
            await adapter.stopInstance({
              instanceId: instance.id,
              nodeId: node.id,
              provider: node.provider,
              externalId: instance.providerRef,
            });
          }
        }
      } catch (err) {
        this.logger.warn(`stop on suspend failed: ${err}`);
      }
      await this.notifications.suspended(sub.userId, instance.hostname);
      suspended++;
    }

    const deleteAfter = Number(this.config.get('SUSPEND_DELETE_AFTER_DAYS', 14));
    const cutoff = new Date(Date.now() - deleteAfter * 86400_000);
    const stale = await SubscriptionModel.find({
      status: 'SUSPENDED',
      updatedAt: { $lt: cutoff },
    });
    for (const sub of stale) {
      await this.provisioning.add(JOBS.DELETE_INSTANCE, { instanceId: sub.instanceId });
    }
    return {
      charged,
      graced,
      suspended,
      deleted: stale.length,
    };
  }

  async sendExpiryReminders(): Promise<{ reminded: number; skipped: number }> {
    const now = new Date();
    const remindWindowStart = new Date(Date.now() + 3 * 86400_000); // 3 days from now
    const remindWindowEnd = new Date(Date.now() + 7 * 86400_000); // 7 days from now
    const alreadyRemindedCutoff = new Date(Date.now() - 86400_000); // reminded > 1 day ago

    // Active subscriptions expiring within 3-7 days that haven't been reminded recently
    const subs = await SubscriptionModel.find({
      status: 'ACTIVE',
      nextBillingDate: { $gte: remindWindowStart, $lte: remindWindowEnd },
      $or: [
        { expiryReminderSentAt: null },
        { expiryReminderSentAt: { $lt: alreadyRemindedCutoff } },
      ],
    });

    let reminded = 0;
    let skipped = 0;

    for (const sub of subs) {
      const plan = await PlanModel.findOne({ _id: sub.planId });
      const instance = await InstanceModel.findOne({ _id: sub.instanceId });
      const user = await UserModel.findOne({ _id: sub.userId });
      if (!plan || !instance || !user) {
        skipped++;
        continue;
      }
      if (plan.priceNgn === 0) {
        skipped++;
        continue;
      }

      try {
        await this.notifications.expiryReminder({
          userId: sub.userId,
          hostname: instance.hostname,
          planName: plan.name,
          expiresAt: sub.nextBillingDate,
          dashboardUrl: `${this.config.get('FRONTEND_URL')}/dashboard/billing`,
        });
        await SubscriptionModel.updateOne(
          { _id: sub.id },
          { $set: { expiryReminderSentAt: new Date() } },
        );
        reminded++;
      } catch (err) {
        this.logger.error(`expiry reminder failed for sub ${sub.id}: ${err}`);
        skipped++;
      }
    }

    return { reminded, skipped };
  }

  private async enterGrace(sub: { id: string; userId: string }, instance: { hostname: string }) {
    const days = Number(this.config.get('GRACE_PERIOD_DAYS', 3));
    const graceEndsAt = new Date(Date.now() + days * 86400_000);
    await SubscriptionModel.updateOne({ _id: sub.id }, { $set: { status: 'GRACE', graceEndsAt } });
    await this.notifications.paymentFailed(sub.userId, instance.hostname, graceEndsAt);
  }
}
