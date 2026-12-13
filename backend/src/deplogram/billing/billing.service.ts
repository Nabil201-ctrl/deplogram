import { Injectable, Logger, Inject } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import Redis from 'ioredis';
import type { Redis as RedisType } from 'ioredis';
import { InjectRedis } from '@nestjs-modules/ioredis';
import { PaystackClient } from './paystack.client.js';
import { addMonth } from './billing-dates.js';
import { DatabaseService } from '../database/database.service.js';
import { PlansService } from '../plans/plans.service.js';
import { ObjectId } from 'mongodb';

export type PaymentStatus = 'PENDING' | 'SUCCESS' | 'FAILED';
export type InvoiceStatus = 'DUE' | 'PAID' | 'VOID' | 'OVERDUE';
export type SubscriptionStatus = 'ACTIVE' | 'GRACE' | 'PAST_DUE' | 'CANCELED' | 'SUSPENDED' | 'UNPAID';
export type BillingAction = 'cancel' | 'upgrade' | 'downgrade';

const GRACE_PERIOD_DAYS = 3;

const QUEUE_WEBHOOKS = 'billing.webhooks';
const QUEUE_PROVISIONING = 'provisioning';

@Injectable()
export class BillingService {
  private readonly logger = new Logger(BillingService.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly paystack: PaystackClient,
    @InjectRedis() private readonly redis: RedisType,
    @InjectQueue(QUEUE_WEBHOOKS) private readonly webhooks: Queue,
    @InjectQueue(QUEUE_PROVISIONING) private readonly provisioning: Queue,
    private readonly plans: PlansService,
  ) {}

  async checkout(userId: string, planSlug: string): Promise<{
    authorizationUrl: string;
    accessCode: string;
    reference: string;
    publicKey: string;
  }> {
    const user = await this.db.getUser(userId);
    if (!user) throw new Error('User not found');
    const email = user.email?.trim();
    if (!email) {
      throw new Error('Add an email address to your account before starting checkout');
    }

    const plan = this.plans.getPublic(planSlug as any);
    if (!plan) throw new Error('Plan not found');
    if (plan.priceNgn === 0) {
      throw new Error('Free plan does not require checkout');
    }

    const amountNgn = Number(plan.priceNgn);
    if (!Number.isFinite(amountNgn) || amountNgn <= 0) {
      throw new Error('This plan has an invalid price');
    }

    const amountKobo = Math.round(amountNgn * 100);
    const reference = `nc-${randomToken(12)}`;
    const workspaceId = (await this.db.currentWorkspace(userId)).id;

    const payments = this.db.getCollection('payments');
    await payments.insertOne({
      _id: reference,
      reference,
      userId,
      workspaceId,
      planId: plan.id,
      amountNgn,
      status: 'PENDING',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    try {
      const init = await this.paystack.initialize({
        email,
        amountKobo,
        reference,
        callbackUrl: `${process.env.FRONTEND_URL}/billing/callback`,
        metadata: {
          userId,
          planId: plan.id,
          planSlug,
        },
      });
      return {
        authorizationUrl: init.data.authorization_url,
        accessCode: init.data.access_code,
        reference,
        publicKey: this.paystack.getPublicKey(),
      };
    } catch (error) {
      await payments.updateOne({ reference }, { $set: { status: 'FAILED', updatedAt: new Date().toISOString() } }).catch(() => undefined);
      throw error;
    }
  }

  async checkPaymentStatus(reference: string): Promise<{
    verified: boolean;
    status: string;
    provisioned: boolean;
  }> {
    const payments = this.db.getCollection('payments');
    const payment = await payments.findOne({ reference });
    if (!payment) return { verified: false, status: 'NOT_FOUND', provisioned: false };
    return {
      verified: payment.status === 'SUCCESS',
      status: payment.status,
      provisioned: payment.status === 'SUCCESS',
    };
  }

  async retryVerification(reference: string): Promise<{ status: string }> {
    const verified = await this.paystack.verify(reference);
    if (verified.data.status === 'success') {
      await this.onChargeSuccess(reference, verified.data);
      return { status: 'SUCCESS' };
    }
    return { status: verified.data.status };
  }

  async enqueueWebhook(rawBody: Buffer | string, signature?: string): Promise<{ received: boolean }> {
    if (!this.paystack.verifySignature(rawBody, signature)) {
      throw new Error('Paystack signature mismatch');
    }
    const payload = typeof rawBody === 'string' ? JSON.parse(rawBody) : JSON.parse(rawBody.toString('utf8'));
    await this.webhooks.add(
      'process-webhook',
      { event: payload.event, data: payload.data, raw: payload },
      { attempts: 5, backoff: { type: 'exponential', delay: 2000 }, jobId: payload.data?.reference },
    );
    return { received: true };
  }

  async processWebhook(payload: { event: string; data: Record<string, any> }): Promise<void> {
    const reference: string | undefined = payload.data?.reference;
    if (!reference) return;
    const lockKey = `deplogram:webhook:${reference}`;
    const lock = await this.redis.set(lockKey, '1', 'EX', 60, 'NX');
    if (!lock) {
      this.logger.warn(`webhook lock miss for ${reference}`);
      return;
    }
    try {
      if (payload.event === 'charge.success') {
        await this.onChargeSuccess(reference, payload.data);
      } else if (payload.event === 'charge.failed') {
        await this.onChargeFailed(reference, payload.data);
      }
    } finally {
      await this.redis.del(lockKey);
    }
  }

  private async onChargeSuccess(reference: string, data: Record<string, any>): Promise<void> {
    const payments = this.db.getCollection('payments');
    const payment = await payments.findOne({ reference });
    if (!payment) {
      this.logger.error(`payment not found for reference ${reference}`);
      return;
    }
    if (payment.status === 'SUCCESS') return;

    const verified = await this.paystack.verify(reference);
    if (verified.data.status !== 'success') return;

    const expectedKobo = payment.amountNgn * 100;
    const currencyOk = !verified.data.currency || verified.data.currency.toUpperCase() === 'NGN';
    const amountOk = verified.data.amount === expectedKobo;
    if (!amountOk || !currencyOk) {
      await payments.updateOne({ reference }, { $set: { status: 'FAILED', updatedAt: new Date().toISOString() } }).catch(() => undefined);
      return;
    }

    const auth = verified.data.authorization;
    await payments.updateOne({ reference }, { $set: { status: 'SUCCESS', updatedAt: new Date().toISOString(), authorizationCode: auth?.authorization_code } }).catch(() => undefined);

    const refreshed = await payments.findOne({ reference });

    if (auth?.authorization_code && auth.reusable) {
      const pms = this.db.getCollection('paymentMethods');
      const existing = await pms.findOne({ userId: payment.userId, authorizationCode: auth.authorization_code });
      if (!existing) {
        await pms.updateMany({ userId: payment.userId, isDefault: true }, { $set: { isDefault: false } });
        await pms.insertOne({
          _id: new ObjectId(),
          id: `pm_${randomToken(12)}`,
          userId: payment.userId,
          authorizationCode: auth.authorization_code,
          last4: auth.last4 ?? '0000',
          cardType: auth.card_type ?? 'unknown',
          bank: auth.bank,
          expMonth: auth.exp_month ? Number(auth.exp_month) : null,
          expYear: auth.exp_year ? Number(auth.exp_year) : null,
          reusable: true,
          isDefault: true,
          createdAt: new Date().toISOString(),
        });
      }
    }

    const subs = this.db.getCollection('subscriptions');
    const existingSub = await subs.findOne({ userId: payment.userId, workspaceId: payment.workspaceId });
    if (!existingSub) {
      await subs.insertOne({
        _id: new ObjectId(),
        id: `sub_${randomToken(12)}`,
        userId: payment.userId,
        workspaceId: payment.workspaceId,
        planId: payment.planId,
        status: 'ACTIVE',
        nextBillingDate: addMonth(new Date()).toISOString(),
        graceEndsAt: null,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      });
    }

    const invoices = this.db.getCollection('invoices');
    await invoices.insertOne({
      _id: new ObjectId(),
      id: `inv_${randomToken(12)}`,
      number: `NC-${String(await invoices.countDocuments() + 1).padStart(6, '0')}`,
      userId: payment.userId,
      workspaceId: payment.workspaceId,
      subscriptionId: null,
      paymentId: payment.id,
      amountNgn: payment.amountNgn,
      status: 'PAID',
      dueDate: new Date().toISOString(),
      paidAt: new Date().toISOString(),
      lineItems: [{ plan: payment.planId, count: 1, unitPriceNgn: payment.amountNgn, amountNgn: payment.amountNgn }],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    if (refreshed?.status === 'SUCCESS' && refreshed.planId && refreshed.planId !== 'free') {
      await this.provisioning.add(
        'provision-instance',
        { userId: payment.userId, workspaceId: payment.workspaceId, planId: refreshed.planId },
        { attempts: 3, backoff: { type: 'exponential', delay: 5000 } },
      );
    }
  }

  private async onChargeFailed(reference: string, data: Record<string, any>): Promise<void> {
    const payments = this.db.getCollection('payments');
    const payment = await payments.findOne({ reference });
    if (!payment || payment.status === 'SUCCESS') return;
    await payments.updateOne({ reference }, { $set: { status: 'FAILED', updatedAt: new Date().toISOString(), rawPayload: data } }).catch(() => undefined);
  }

  async listPaymentMethods(userId: string): Promise<Array<{
    id: string;
    last4: string | null;
    cardType: string | null;
    bank: string | null;
    expMonth: number | null;
    expYear: number | null;
    isDefault: boolean;
    createdAt: string;
  }>> {
    const pms = this.db.getCollection('paymentMethods');
    const docs = await pms.find({ userId }).sort({ createdAt: -1 }).toArray();
    return docs.map((d: any) => ({
      id: d.id,
      last4: d.last4 || null,
      cardType: d.cardType || null,
      bank: d.bank || null,
      expMonth: d.expMonth || null,
      expYear: d.expYear || null,
      isDefault: d.isDefault,
      createdAt: d.createdAt,
    }));
  }

  async addPaymentMethodPlaceholder(): Promise<never> {
    throw new Error('Add a card by completing checkout; Paystack authorization is stored on success');
  }

  async deletePaymentMethod(userId: string, id: string): Promise<{ message: string }> {
    const pms = this.db.getCollection('paymentMethods');
    const res = await pms.deleteOne({ id, userId });
    if (!res.deletedCount) throw new Error('Payment method not found');
    return { message: 'Payment method removed' };
  }

  async listPayments(userId: string, page: number, limit: number): Promise<{
    items: Array<{ id: string; reference: string; amountNgn: number; status: string; channel?: string | null; createdAt: string; updatedAt: string }>;
    meta: { total: number; page: number; limit: number; totalPages: number };
  }> {
    const payments = this.db.getCollection('payments');
    const [total, docs] = await Promise.all([
      payments.countDocuments({ userId }),
      payments.find({ userId }).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).toArray(),
    ]);
    return {
      items: docs.map((d: any) => ({ id: d.id, reference: d.reference, amountNgn: d.amountNgn, status: d.status, createdAt: d.createdAt, updatedAt: d.updatedAt })),
      meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
    };
  }

  async listInvoices(userId: string, page: number, limit: number): Promise<{
    items: Array<{ id: string; number: string; amountNgn: number; status: string; dueDate: string; paidAt: string | null; lineItems: any[]; createdAt: string }>;
    meta: { total: number; page: number; limit: number; totalPages: number };
  }> {
    const invoices = this.db.getCollection('invoices');
    const [total, docs] = await Promise.all([
      invoices.countDocuments({ userId }),
      invoices.find({ userId }).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).toArray(),
    ]);
    return {
      items: docs.map((d: any) => ({ id: d.id, number: d.number, amountNgn: d.amountNgn, status: d.status, dueDate: d.dueDate, paidAt: d.paidAt, lineItems: d.lineItems, createdAt: d.createdAt })),
      meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
    };
  }

  async getInvoice(userId: string, id: string): Promise<{
    id: string;
    number: string;
    amountNgn: number;
    status: string;
    dueDate: string;
    paidAt: string | null;
    lineItems: any[];
    createdAt: string;
    updatedAt: string;
  } | null> {
    const invoices = this.db.getCollection('invoices');
    const d = await invoices.findOne({ id, userId });
    if (!d) return null;
    return { id: d.id, number: d.number, amountNgn: d.amountNgn, status: d.status, dueDate: d.dueDate, paidAt: d.paidAt, lineItems: d.lineItems, createdAt: d.createdAt, updatedAt: d.updatedAt };
  }
}

function randomToken(bytes: number): string {
  const crypto = require('node:crypto');
  return crypto.randomBytes(bytes).toString('hex');
}
