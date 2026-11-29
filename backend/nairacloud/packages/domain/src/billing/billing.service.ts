import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import Redis from 'ioredis';
import {
  AppError,
  JOBS,
  QUEUES,
  REDIS_KEYS,
  paginationMeta,
  randomToken,
} from '@nairacloud/common';
import {
  InstanceModel,
  InstanceStatus,
  InvoiceStatus,
  InvoiceModel,
  MongooseService,
  PartnerDeploymentBillingModel,
  PaymentMethodModel,
  PaymentModel,
  PaymentStatus,
  PlanModel,
  SubscriptionModel,
  UserModel,
  UsageMetricModel,
  type ClientSession,
} from '@nairacloud/mongoose';
import { injectRedis } from '../redis/redis.module';
import { PaystackClient } from './paystack.client';
import { addMonth } from './billing-dates';
import { NotificationsService } from '../notifications/notifications.service';
import { ReferralService } from '../referrals/referrals.service';

export type Tx = ClientSession;

@Injectable()
export class BillingService {
  private readonly logger = new Logger(BillingService.name);

  constructor(
    private readonly db: MongooseService,
    private readonly paystack: PaystackClient,
    private readonly config: ConfigService,
    @injectRedis() private readonly redis: Redis,
    @InjectQueue(QUEUES.BILLING_WEBHOOKS) private readonly webhooks: Queue,
    @InjectQueue(QUEUES.PROVISIONING) private readonly provisioning: Queue,
    @InjectQueue(QUEUES.BILLING) private readonly billing: Queue,
    private readonly notifications: NotificationsService,
    private readonly referrals: ReferralService,
  ) {}

  async checkout(userId: string, instanceId: string) {
    const instance = await InstanceModel.findOne({ _id: instanceId, userId });
    if (!instance) throw new AppError('NOT_FOUND', 'Instance not found', 404);
    const user = await UserModel.findOne({ _id: instance.userId });
    if (!user) throw new AppError('NOT_FOUND', 'User not found', 404);
    const email = user.email?.trim();
    if (!email) {
      throw new AppError(
        'EMAIL_REQUIRED',
        'Add an email address to your account before starting checkout',
        400,
      );
    }
    const plan = await PlanModel.findOne({ _id: instance.planId });
    if (!plan) throw new AppError('NOT_FOUND', 'Plan not found', 404);
    if (plan.priceNgn === 0) {
      throw new AppError('NO_PAYMENT_NEEDED', 'Free plan does not require checkout', 400);
    }
    const amountNgn = Number(plan.priceNgn);
    if (!Number.isFinite(amountNgn) || amountNgn <= 0) {
      throw new AppError(
        'INVALID_PLAN_PRICE',
        'This plan has an invalid price. Please contact support.',
        400,
      );
    }
    const amountKobo = Math.round(amountNgn * 100);
    const existingPaid = await PaymentModel.findOne({
      instanceId,
      status: PaymentStatus.SUCCESS,
    });
    if (existingPaid) {
      throw new AppError('ALREADY_PAID', 'This instance is already paid', 409);
    }

    const reference = `nc_${randomToken(12)}`;
    await PaymentModel.create({
      userId,
      instanceId,
      reference,
      amountNgn,
      status: PaymentStatus.PENDING,
    });

    try {
      const init = await this.paystack.initialize({
        email,
        amountKobo,
        reference,
        callbackUrl: this.frontendUrl('/billing/callback'),
        metadata: { instanceId, userId, planId: instance.planId },
      });
      return {
        authorization_url: init.authorization_url,
        access_code: init.access_code,
        reference,
        publicKey: this.config.get('PAYSTACK_PUBLIC_KEY'),
      };
    } catch (error) {
      // Don't leave an orphaned PENDING payment behind when Paystack refuses
      // to open a checkout (expired key, provider outage, validation error).
      await PaymentModel.updateOne(
        { reference },
        {
          $set: {
            status: PaymentStatus.FAILED,
            rawPayload: {
              init_error: error instanceof Error ? error.message : String(error),
            },
          },
        },
      ).catch((cleanupError: unknown) => {
        this.logger.error(`Failed to mark payment ${reference} as FAILED`, cleanupError);
      });
      throw error;
    }
  }

  private frontendUrl(path: string): string | undefined {
    const base = (this.config.get<string>('FRONTEND_URL') ?? '').trim().replace(/\/+$/, '');
    return base ? `${base}${path}` : undefined;
  }

  /**
   * Fast-ack webhook: verify signature, enqueue, return 200.
   * State is only flipped by the worker after idempotent processing.
   */
  async enqueueWebhook(rawBody: Buffer, signature: string | undefined) {
    if (!this.paystack.verifySignature(rawBody, signature)) {
      throw new AppError('INVALID_SIGNATURE', 'Paystack signature mismatch', 401);
    }
    const payload = JSON.parse(rawBody.toString('utf8')) as {
      event: string;
      data: { reference?: string };
    };
    await this.webhooks.add(
      JOBS.PROCESS_WEBHOOK,
      { event: payload.event, data: payload.data, raw: payload },
      {
        attempts: 5,
        backoff: { type: 'exponential', delay: 2000 },
        jobId: payload.data?.reference,
      },
    );
    return { received: true };
  }

  async processWebhook(payload: { event: string; data: Record<string, any> }) {
    const reference: string | undefined = payload.data?.reference;
    if (!reference) return;
    const lock = await this.redis.set(REDIS_KEYS.webhookLock(reference), '1', 'EX', 60, 'NX');
    if (!lock) {
      this.logger.warn(`webhook lock miss for ${reference}`);
      return;
    }
    try {
      if (payload.event === 'charge.success') {
        await this.onChargeSuccess(reference, payload.data);
      } else if (payload.event === 'charge.failed' || payload.data?.status === 'failed') {
        await this.onChargeFailed(reference, payload.data);
      }
    } finally {
      await this.redis.del(REDIS_KEYS.webhookLock(reference));
    }
  }

  async onChargeSuccess(reference: string, data: Record<string, any>) {
    const payment = await PaymentModel.findOne({ reference });
    if (!payment) {
      this.logger.error(`payment not found for reference ${reference}`);
      return;
    }
    if (payment.status === 'SUCCESS') return;

    const verified = await this.paystack.verify(reference);
    if (verified.status !== 'success') {
      this.logger.warn(`verify() did not confirm success for ${reference}`);
      return;
    }

    const expectedKobo = payment.amountNgn * 100;
    const currencyOk = !verified.currency || verified.currency.toUpperCase() === 'NGN';
    const amountOk = verified.amount === expectedKobo;
    if (!amountOk || !currencyOk) {
      this.logger.error(
        `payment.amount_mismatch ref=${reference} expected=${expectedKobo} paid=${verified.amount} currency=${verified.currency}`,
      );
      await PaymentModel.updateOne(
        { _id: payment.id },
        {
          $set: {
            status: 'FAILED',
            rawPayload: {
              ...(typeof data === 'object' && data ? data : {}),
              amount_mismatch: {
                reason: 'amount_mismatch',
                expectedKobo,
                paidKobo: verified.amount,
                currency: verified.currency ?? null,
              },
            },
          },
        },
      );
      return;
    }

    const auth = verified.authorization;
    const checkoutInvoice: { number: string; hostname: string; planName: string } = {
      number: '',
      hostname: '',
      planName: '',
    };
    let checkoutPaid = false;
    await this.db.withTransaction(async (tx) => {
      await PaymentModel.updateOne(
        { _id: payment.id },
        {
          $set: {
            status: 'SUCCESS',
            rawPayload: data,
            authorizationCode: auth?.authorization_code,
          },
        },
      ).session(tx);

      if (auth?.authorization_code && auth.reusable) {
        const existing = await PaymentMethodModel.findOne({
          userId: payment.userId,
          authorizationCode: auth.authorization_code,
        }).session(tx);
        if (!existing) {
          await PaymentMethodModel.updateMany(
            { userId: payment.userId, isDefault: true },
            { $set: { isDefault: false } },
          ).session(tx);
          await PaymentMethodModel.create(
            [
              {
                userId: payment.userId,
                authorizationCode: auth.authorization_code,
                last4: auth.last4 ?? '0000',
                cardType: auth.card_type ?? 'unknown',
                bank: auth.bank,
                expMonth: auth.exp_month,
                expYear: auth.exp_year,
                reusable: true,
                isDefault: true,
              },
            ],
            { session: tx },
          );
        }
      }

      if (payment.instanceId) {
        const instance = await InstanceModel.findOne({ _id: payment.instanceId }).session(tx);
        const subscription = instance
          ? await SubscriptionModel.findOne({ instanceId: instance.id }).session(tx)
          : null;
        if (instance && !subscription) {
          const sub = await SubscriptionModel.create(
            [
              {
                userId: payment.userId,
                instanceId: instance.id,
                planId: instance.planId,
                status: 'ACTIVE',
                nextBillingDate: addMonth(new Date()),
              },
            ],
            { session: tx },
          );
          const subDoc = Array.isArray(sub) ? sub[0] : sub;
          await PaymentModel.updateOne(
            { _id: payment.id },
            { $set: { subscriptionId: subDoc.id } },
          ).session(tx);
          const number = await nextInvoiceNumber(tx);
          await InvoiceModel.create(
            [
              {
                userId: payment.userId,
                subscriptionId: subDoc.id,
                paymentId: payment.id,
                amountNgn: payment.amountNgn,
                status: InvoiceStatus.PAID,
                dueDate: new Date(),
                paidAt: new Date(),
                number,
              },
            ],
            { session: tx },
          );
          checkoutInvoice.number = number;
          checkoutInvoice.hostname = instance.hostname;
          const plan = await InstanceModel.findOne({ _id: instance.planId }).then((p) => p);
          checkoutInvoice.planName = plan?.name ?? 'Plan';
          checkoutPaid = true;
        } else if (instance && subscription) {
          await SubscriptionModel.updateOne(
            { _id: subscription.id },
            {
              $set: {
                status: 'ACTIVE',
                nextBillingDate: addMonth(subscription.nextBillingDate),
                graceEndsAt: null,
              },
            },
          ).session(tx);
          await PaymentModel.updateOne(
            { _id: payment.id },
            { $set: { subscriptionId: subscription.id } },
          ).session(tx);
          if (instance.status === InstanceStatus.SUSPENDED) {
            await InstanceModel.updateOne(
              { _id: instance.id },
              { $set: { status: InstanceStatus.STOPPED } },
            ).session(tx);
          }
        }
      }
    });

    if (checkoutPaid) {
      await this.notifications.invoicePaid({
        userId: payment.userId,
        number: checkoutInvoice.number,
        amountNgn: payment.amountNgn,
        planName: checkoutInvoice.planName,
        hostname: checkoutInvoice.hostname,
        paidAt: new Date(),
        dashboardUrl: `${this.config.get('FRONTEND_URL')}/dashboard/billing/invoices`,
      });
    }

    const refreshed = await PaymentModel.findOne({ _id: payment.id });
    if (refreshed?.instanceId) {
      const instance = await InstanceModel.findOne({ _id: refreshed.instanceId });
      if (instance && instance.status === InstanceStatus.CREATING) {
        await this.provisioning.add(
          JOBS.PROVISION_INSTANCE,
          { instanceId: instance.id },
          { attempts: 3, backoff: { type: 'exponential', delay: 5000 } },
        );
      }
      // A confirmed instance payment — if the buyer was referred, this releases
      // the referrer's reward (the referral row gates it to first purchase only).
      await this.referrals.rewardOnFirstPurchase(payment.userId);
    }
  }

  async onChargeFailed(reference: string, data: Record<string, any>) {
    const payment = await PaymentModel.findOne({ reference });
    if (!payment || payment.status === 'SUCCESS') return;
    await PaymentModel.updateOne(
      { _id: payment.id },
      { $set: { status: 'FAILED', rawPayload: data } },
    );
  }

  async retryVerification(reference: string) {
    const verified = await this.paystack.verify(reference);
    if (verified.status === 'success') {
      await this.onChargeSuccess(reference, verified);
      return { status: 'SUCCESS' };
    }
    return { status: verified.status };
  }

  /**
   * Run a reconcile cycle: find payments stuck in a non-terminal state
   * (not SUCCESS/FAILED) and re-verify them with Paystack.
   * Intended as a repeatable job (every 5 minutes) to drive the
   * stuck-instance rate toward zero without manual intervention.
   */
  async reconcilePayments() {
    const payments = await PaymentModel.find({
      status: { $nin: ['SUCCESS', 'FAILED'] },
    }).lean();
    for (const payment of payments) {
      try {
        const paystackResp = await this.paystack.verify(payment.reference);
        if (paystackResp && paystackResp.status === 'success') {
          await this.onChargeSuccess(payment.reference, paystackResp);
        } else {
          await PaymentModel.updateOne({ _id: payment.id }, { $set: { status: 'FAILED' } });
        }
      } catch (err) {
        this.logger.error(`Payment reconcile failed for reference ${payment.reference}`, err);
        // Leave in current state; next cycle will retry
      }
    }
    this.logger.log(`Payment reconcile cycle completed — ${payments.length} payments checked`);
  }

  /**
   * Check if a payment reference has been verified and provisioned.
   * Used by the frontend polling loop while instance is CREATING.
   */
  async checkPaymentStatus(reference: string): Promise<{
    verified: boolean;
    status: string;
    provisioned: boolean;
  }> {
    const payment = await PaymentModel.findOne({ reference });
    if (!payment) return { verified: false, status: 'NOT_FOUND', provisioned: false };

    const instance = payment.instanceId
      ? await InstanceModel.findOne({ _id: payment.instanceId })
      : null;

    return {
      verified: payment.status === 'SUCCESS',
      status: payment.status,
      provisioned: !!instance && instance.status !== InstanceStatus.CREATING,
    };
  }

  async listPayments(page: number, limit: number, userId?: string) {
    const where = userId ? { userId } : {};
    const [total, rows] = await Promise.all([
      PaymentModel.countDocuments(where),
      PaymentModel.find(where)
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit),
    ]);
    const items = rows.map((p) => {
      const raw = (p.rawPayload ?? {}) as Record<string, any>;
      const channel = raw?.channel ?? raw?.data?.channel ?? raw?.authorization?.channel ?? '—';
      const statusMap: Record<string, string> = {
        SUCCESS: 'Success',
        FAILED: 'Failed',
        PENDING: 'Pending',
      };
      return {
        id: p.id,
        reference: p.reference,
        customerId: p.userId,
        amount: p.amountNgn,
        amountNgn: p.amountNgn,
        status: statusMap[p.status] ?? p.status,
        channel: typeof channel === 'string' ? channel : '—',
        webhookAt: p.updatedAt?.toISOString?.() ?? new Date().toISOString(),
        createdAt: p.createdAt?.toISOString?.() ?? new Date().toISOString(),
      };
    });
    return { items, meta: paginationMeta(page, limit, total) };
  }

  async listPaymentMethods(userId: string) {
    const rows = await PaymentMethodModel.find({ userId }).sort({ createdAt: -1 });
    return rows.map((pm) => ({
      id: pm.id,
      last4: pm.last4,
      cardType: pm.cardType,
      bank: pm.bank,
      expMonth: pm.expMonth,
      expYear: pm.expYear,
      isDefault: pm.isDefault,
      createdAt: pm.createdAt?.toISOString?.() ?? null,
    }));
  }

  async addPaymentMethodPlaceholder() {
    throw new AppError(
      'USE_CHECKOUT',
      'Add a card by completing checkout; Paystack authorization is stored on success',
      400,
    );
  }

  async deletePaymentMethod(userId: string, id: string) {
    const pm = await PaymentMethodModel.findOne({ _id: id, userId });
    if (!pm) throw new AppError('NOT_FOUND', 'Payment method not found', 404);
    await PaymentMethodModel.deleteOne({ _id: id });
    return { message: 'Payment method removed' };
  }

  // ---------- Partner hosting-platform billing ----------

  async partnerUsage(partnerId: string, months: number = 1) {
    const since = new Date();
    since.setMonth(since.getMonth() - months);
    const instances = await InstanceModel.find({ partnerId, deletedAt: null }).select(
      '_id planId hostname status',
    );
    if (!instances.length) {
      return {
        instanceCount: 0,
        since: since.toISOString(),
        totals: { cpuPct: 0, ramMb: 0, diskGb: 0, networkMb: 0, totalNgn: 0 },
        perInstance: [],
      };
    }
    const instanceIds = instances.map((i) => i.id);

    // Average per-instance metrics over the window
    const metrics = await UsageMetricModel.aggregate([
      { $match: { instanceId: { $in: instanceIds }, timestamp: { $gte: since } } },
      {
        $group: {
          _id: '$instanceId',
          cpuPct: { $avg: '$cpuPct' },
          ramMb: { $avg: '$ramMb' },
          diskGb: { $avg: '$diskGb' },
          networkMb: { $avg: '$networkMb' },
        },
      },
    ]);
    const mByInstance = new Map(metrics.map((m) => [m._id, m]));

    const planPrices = new Map<string, number>();
    const planSlugs = new Set<string>();
    for (const inst of instances) {
      planSlugs.add(inst.planId);
    }
    const plans = await PlanModel.find({ _id: { $in: [...planSlugs] } });
    const planById = new Map<string, any>();
    for (const p of plans) planById.set(String(p._id), p);

    const perInstance = instances.map((inst) => {
      const m = mByInstance.get(inst.id);
      const plan = planById.get(String(inst.planId));
      return {
        id: inst.id,
        hostname: inst.hostname,
        status: inst.status,
        cpuPct: m?.cpuPct ?? 0,
        ramMb: m?.ramMb ?? 0,
        diskGb: m?.diskGb ?? 0,
        networkMb: m?.networkMb ?? 0,
      };
    });

    const avg = (sel: (m: any) => number) => {
      const vals = perInstance.map(sel);
      return vals.reduce((a, b) => a + b, 0) / perInstance.length;
    };

    const totalNgn = perInstance.reduce((sum, inst) => {
      const plan = planById.get(inst.id);
      return sum + (plan?.priceNgn ?? 0);
    }, 0);

    return {
      instanceCount: instances.length,
      since: since.toISOString(),
      totals: {
        cpuPct: avg((m) => m.cpuPct),
        ramMb: avg((m) => m.ramMb),
        diskGb: avg((m) => m.diskGb),
        networkMb: avg((m) => m.networkMb),
        totalNgn: totalNgn,
      },
      perInstance,
    };
  }

  // ---------- Per-deployment pay-per-use billing for hosting partners ----------

  async createDeploymentCharge(input: {
    partnerId: string;
    instanceId: string;
    deploymentId?: string;
    planName: string;
    cpu: number;
    ramMb: number;
    storageGb: number;
    priceNgn: number;
    partnerEmail: string;
    partnerName: string;
  }): Promise<{ id: string; status: string; priceNgn: number }> {
    const charge = await PartnerDeploymentBillingModel.create({
      partnerId: input.partnerId,
      instanceId: input.instanceId,
      deploymentId: input.deploymentId ?? null,
      planName: input.planName,
      cpu: input.cpu,
      ramMb: input.ramMb,
      storageGb: input.storageGb,
      priceNgn: input.priceNgn,
      amountNgn: input.priceNgn,
      status: 'PENDING',
    });
    return { id: String(charge._id), status: 'PENDING', priceNgn: charge.priceNgn };
  }

  async chargeDeploymentCharge(
    chargeId: string,
    email: string,
  ): Promise<{ status: string; charge: any }> {
    const charge = await PartnerDeploymentBillingModel.findOne({ _id: chargeId });
    if (!charge) {
      throw new AppError('NOT_FOUND', 'Deployment charge not found', 404);
    }
    if (charge.status !== 'PENDING') {
      throw new AppError('VALIDATION_ERROR', 'Charge is not pending', 400);
    }
    if (charge.priceNgn <= 0) {
      throw new AppError('VALIDATION_ERROR', 'No amount to charge', 400);
    }

    // Find a card on file for this partner.
    const pm = await PaymentMethodModel.findOne({
      userId: charge.partnerId,
      provider: 'paystack',
      authorizationCode: { $exists: true, $ne: null },
    });
    if (!pm) {
      charge.status = 'FAILED';
      charge.failureReason = 'No payment method on file';
      charge.updatedAt = new Date();
      await charge.save();
      throw new AppError(
        'PAYMENT_REQUIRED',
        'No payment method on file; add a card before provisioning deployments',
        402,
      );
    }

    const amountKobo = Math.round(charge.priceNgn * 100);
    const reference = `pd_charge_${charge.id}_${Date.now()}`;

    try {
      const result = await this.paystack.chargeAuthorization({
        email,
        amountKobo,
        authorizationCode: pm.authorizationCode,
        reference,
      });
      if (!result.status) {
        charge.status = 'FAILED';
        charge.failureReason = result.message ?? 'Charge failed';
        charge.updatedAt = new Date();
        await charge.save();
        throw new AppError('PAYMENT_FAILED', result.message ?? 'Charge failed', 402);
      }
      charge.status = 'CHARGED';
      charge.paystackReference = result.data.reference;
      charge.amountNgn = result.data.amount / 100;
      charge.paidAt = new Date();
      charge.updatedAt = new Date();
      await charge.save();
      return { status: 'CHARGED', charge };
    } catch (err) {
      const msg = (err as Error).message;
      charge.status = 'FAILED';
      charge.failureReason = msg;
      charge.updatedAt = new Date();
      await charge.save();
      throw new AppError('PAYMENT_FAILED', msg, 402);
    }
  }

  async listDeploymentCharges(partnerId: string, page: number, limit: number) {
    const [total, rows] = await Promise.all([
      PartnerDeploymentBillingModel.countDocuments({ partnerId }),
      PartnerDeploymentBillingModel.find({ partnerId })
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
    ]);
    return {
      items: rows.map((c: any) => ({
        id: String(c._id),
        instanceId: c.instanceId ?? null,
        deploymentId: c.deploymentId ?? null,
        planName: c.planName,
        cpu: c.cpu,
        ramMb: c.ramMb,
        storageGb: c.storageGb,
        amountNgn: c.amountNgn,
        status: c.status,
        paystackReference: c.paystackReference,
        failedAt: c.failedAt?.toISOString?.() ?? null,
        paidAt: c.paidAt?.toISOString?.() ?? null,
        createdAt: c.createdAt?.toISOString?.() ?? null,
      })),
      meta: paginationMeta(page, limit, total),
    };
  }

  async createPartnerInvoice(partnerId: string) {
    const instances = await InstanceModel.find({
      partnerId,
      deletedAt: null,
      status: { $ne: InstanceStatus.DELETED },
    });
    if (!instances.length)
      throw new AppError('NOT_FOUND', 'No instances to bill for this partner', 404);

    const plans = await PlanModel.find({
      _id: { $in: [...new Set(instances.map((i) => i.planId))] },
    });
    const planById = new Map(plans.map((p) => [String(p._id), p]));

    const lineItems: { plan: string; count: number; unitPriceNgn: number; amountNgn: number }[] =
      [];
    const planCounts = new Map<string, number>();
    for (const inst of instances) {
      planCounts.set(inst.planId, (planCounts.get(inst.planId) ?? 0) + 1);
    }
    for (const [planId, count] of planCounts) {
      const plan = planById.get(planId);
      if (!plan) continue;
      lineItems.push({
        plan: plan.name,
        count,
        unitPriceNgn: plan.priceNgn,
        amountNgn: plan.priceNgn * count,
      });
    }

    const amountNgn = lineItems.reduce((sum, item) => sum + item.amountNgn, 0);
    const now = new Date();
    const dueDate = addMonth(now);

    const invoice = await InvoiceModel.create({
      userId: partnerId,
      amountNgn,
      currency: 'NGN',
      status: InvoiceStatus.DUE,
      dueDate,
      number: await nextInvoiceNumber(),
      createdAt: now,
      partnerId,
      lineItems,
    });

    return {
      id: invoice.id,
      number: invoice.number,
      amountNgn,
      currency: invoice.currency,
      status: invoice.status,
      dueDate: invoice.dueDate.toISOString(),
      lineItems,
      createdAt: invoice.createdAt.toISOString(),
    };
  }

  // List invoices billed to a partner hosting platform.
  async listPartnerInvoices(partnerId: string, page: number, limit: number) {
    const [total, rows] = await Promise.all([
      InvoiceModel.countDocuments({ partnerId }),
      InvoiceModel.find({ partnerId })
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
    ]);
    return {
      items: rows.map((inv: any) => ({
        id: inv.id,
        number: inv.number,
        amountNgn: inv.amountNgn,
        currency: inv.currency,
        status: inv.status,
        dueDate: inv.dueDate?.toISOString?.() ?? null,
        paidAt: inv.paidAt?.toISOString?.() ?? null,
        lineItems: inv.lineItems,
        createdAt: inv.createdAt?.toISOString?.() ?? null,
      })),
      meta: paginationMeta(page, limit, total),
    };
  }
}

export async function nextInvoiceNumber(session?: Tx): Promise<string> {
  const count = await (session
    ? InvoiceModel.countDocuments().session(session)
    : InvoiceModel.countDocuments());
  return `NC-${String(count + 1).padStart(6, '0')}`;
}
