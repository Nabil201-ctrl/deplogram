import { Injectable, Logger } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { JOBS, QUEUES } from '@nairacloud/common';
import { ConfigService } from '@nestjs/config';
import {
  InstanceModel,
  NotificationModel,
  NotificationSettingsModel,
  PlanModel,
  UserModel,
} from '@nairacloud/mongoose';
import { MailService } from '../mail/mail.service';
import {
  abuseSuspensionEmail,
  clusterFullEmail,
  expiryReminderEmail,
  instanceStatusEmail,
  invoiceEmail,
  orderPlacedEmail,
  orderReadyEmail,
  paymentFailedEmail,
  quarantineSuspensionEmail,
  suspensionEmail,
  usageMonitoringEmail,
  usageThresholdExceededEmail,
  planUpgradeEmail,
} from '../mail/templates';
import { RealtimePublisher } from '../realtime/realtime.publisher';

export interface InvoiceEmailInput {
  userId: string;
  number: string;
  amountNgn: number;
  currency?: string;
  planName: string;
  hostname: string;
  paidAt: Date;
  dashboardUrl: string;
}

@Injectable()
export class NotificationsService {
  private readonly logger = new Logger(NotificationsService.name);

  constructor(
    private readonly mail: MailService,
    private readonly realtime: RealtimePublisher,
    private readonly config: ConfigService,
    @InjectQueue(QUEUES.NOTIFICATIONS) private readonly queue: Queue,
  ) {}

  async enqueueInApp(userId: string, type: string, title: string, body: string, metadata?: object) {
    await this.queue.add(JOBS.SEND_IN_APP, { userId, type, title, body, metadata });
  }

  async deliverInApp(userId: string, type: string, title: string, body: string, metadata?: object) {
    const settings = await NotificationSettingsModel.findOne({ userId });
    if (settings && !settings.inAppAlerts) return;
    await NotificationModel.create({
      userId,
      type,
      title,
      body,
      metadata: metadata as object | undefined,
    });
    await this.realtime.alert(userId, { type, title, body });
  }

  async invoicePaid(input: InvoiceEmailInput) {
    const [user, settings] = await Promise.all([
      UserModel.findOne({ _id: input.userId }),
      NotificationSettingsModel.findOne({ userId: input.userId }),
    ]);
    if (!user) return;
    (user as any).notificationSettings = settings ?? null;
    const tpl = invoiceEmail({
      name: user.name,
      ...input,
    });
    await this.deliverInApp(
      input.userId,
      'billing.invoice',
      tpl.subject,
      `Invoice ${input.number} for ${input.amountNgn} NGN — plan ${input.planName}`,
      {
        number: input.number,
        amountNgn: input.amountNgn,
        planName: input.planName,
        hostname: input.hostname,
      },
    );
    if (settings?.emailBillingAlerts !== false) {
      try {
        await this.mail.send({ to: user.email, ...tpl });
      } catch (err) {
        this.logger.error(`invoice email failed for ${input.number}: ${err}`);
      }
    }
  }

  async orderPlaced(input: {
    userId: string;
    hostname: string;
    planName: string;
    manual?: boolean;
  }) {
    const user = await UserModel.findOne({ _id: input.userId });
    if (!user) return;
    const settings = await NotificationSettingsModel.findOne({ userId: input.userId });
    const tpl = orderPlacedEmail({
      name: user.name,
      hostname: input.hostname,
      planName: input.planName,
      manual: input.manual,
    });
    await this.deliverInApp(
      input.userId,
      'instance.order',
      tpl.subject,
      input.manual
        ? `Order received for ${input.hostname} (${input.planName}) — preparing your cluster`
        : `Order received for ${input.hostname} (${input.planName}) — provisioning shortly`,
      { hostname: input.hostname, planName: input.planName, manual: Boolean(input.manual) },
    );
    if (settings?.emailInstanceAlerts !== false) {
      try {
        await this.mail.send({ to: user.email, ...tpl });
      } catch (err) {
        this.logger.error(`order email failed for ${input.userId}: ${err}`);
      }
    }
  }

  /** Email + in-app when a waitlisted/manual order finishes and the instance is RUNNING. */
  async orderReady(instanceId: string) {
    const instance = await InstanceModel.findOne({ _id: instanceId });
    if (!instance) return;
    const [user, plan, settings] = await Promise.all([
      UserModel.findOne({ _id: instance.userId }),
      PlanModel.findOne({ _id: instance.planId }),
      NotificationSettingsModel.findOne({ userId: instance.userId }),
    ]);
    if (!user) return;
    const base = (this.config.get<string>('FRONTEND_URL') ?? 'https://www.nairacloud.xyz')
      .trim()
      .replace(/\/+$/, '');
    const dashboardUrl = `${base}/dashboard/instances/${instance.id}`;
    const planName = plan?.name ?? 'your plan';
    const tpl = orderReadyEmail({
      name: user.name,
      hostname: instance.hostname,
      planName,
      dashboardUrl,
    });
    await this.realtime.instanceStatus(instance.id, instance.userId, instance.status);
    await this.deliverInApp(
      instance.userId,
      'instance.ready',
      tpl.subject,
      `Your order for ${instance.hostname} is ready`,
      { hostname: instance.hostname, planName, instanceId: instance.id },
    );
    if (settings?.emailInstanceAlerts !== false) {
      try {
        await this.mail.send({ to: user.email, ...tpl });
      } catch (err) {
        this.logger.error(`order ready email failed for ${instanceId}: ${err}`);
      }
    }
  }

  /**
   * User-facing email sent when an instance could not be placed automatically.
   * `reason` comes from the scheduler and only decides *whether we may claim
   * the cluster is full*: a policy/config gate must never be reported as
   * capacity. The reason itself (allowlists, node state) stays internal — it
   * is infrastructure, not customer information.
   */
  async clusterFull(input: {
    userId: string;
    hostname?: string;
    planName?: string;
    reason?: string;
  }) {
    const user = await UserModel.findOne({ _id: input.userId });
    if (!user) return;
    const settings = await NotificationSettingsModel.findOne({ userId: input.userId });
    const atCapacity = !input.reason || input.reason === 'NO_CAPACITY';
    const tpl = clusterFullEmail({
      name: user.name,
      hostname: input.hostname ?? '—',
      atCapacity,
    });
    await this.deliverInApp(
      input.userId,
      'instance.capacity',
      tpl.subject,
      atCapacity ? 'Your cluster is at capacity' : 'Your instance is queued',
      { hostname: input.hostname },
    );
    if (settings?.emailInstanceAlerts !== false) {
      try {
        await this.mail.send({ to: user.email, ...tpl });
      } catch (err) {
        this.logger.error(`capacity email failed for ${input.userId}: ${err}`);
      }
    }
  }

  /**
   * User-facing alert sent when the user's own instance is approaching its
   * allocated plan quota (CPU / RAM / disk). Only about their own instance,
   * never node- or cluster-level capacity.
   */
  async usageThresholdExceeded(input: {
    userId: string;
    instanceHostname: string;
    resource: 'cpu' | 'ram' | 'disk';
    usagePct: number;
    used: number;
    quota: number;
    noisyNeighbor?: boolean;
  }): Promise<void> {
    const user = await UserModel.findOne({ _id: input.userId });
    if (!user) return;
    const settings = await NotificationSettingsModel.findOne({ userId: input.userId });
    const tpl = usageThresholdExceededEmail({
      name: user.name,
      instanceHostname: input.instanceHostname,
      resource: input.resource,
      usagePct: input.usagePct,
      used: input.used,
      quota: input.quota,
      noisyNeighbor: input.noisyNeighbor ?? false,
    });
    await this.deliverInApp(
      input.userId,
      'instance.usage_threshold',
      tpl.subject,
      `Almost out of ${input.resource} on ${input.instanceHostname}`,
      { resource: input.resource, usagePct: input.usagePct },
    );
    if (settings?.emailInstanceAlerts !== false) {
      try {
        await this.mail.send({ to: user.email, ...tpl });
      } catch (err) {
        this.logger.error(`usage threshold email failed for ${input.userId}: ${err}`);
      }
    }
  }

  /**
   * User-facing usage-monitoring email. Tells the user we monitored their usage
   * and added resources so the instance doesn't crash. Two variants:
   *  - still running: "we monitored and added more resources so it does not crash"
   *  - not still running: same statement plus that things have likely gone
   *    out of hand in the cluster and a noisy neighbor is not tolerated.
   */
  async usageMonitoring(input: {
    userId: string;
    instanceHostname: string;
    usagePct: number;
    isServiceRunning: boolean;
    resourcesAdded: boolean;
  }): Promise<void> {
    const user = await UserModel.findOne({ _id: input.userId });
    if (!user) return;
    const settings = await NotificationSettingsModel.findOne({ userId: input.userId });
    const tpl = usageMonitoringEmail({
      name: user.name,
      instanceHostname: input.instanceHostname,
      usagePct: input.usagePct,
      isServiceRunning: input.isServiceRunning,
      resourcesAdded: input.resourcesAdded,
    });
    await this.deliverInApp(
      input.userId,
      'instance.usage',
      tpl.subject,
      `Usage spike on ${input.instanceHostname}`,
      { usagePct: input.usagePct, isServiceRunning: input.isServiceRunning },
    );
    if (settings?.emailInstanceAlerts !== false) {
      try {
        await this.mail.send({ to: user.email, ...tpl });
      } catch (err) {
        this.logger.error(`usage monitoring email failed for ${input.userId}: ${err}`);
      }
    }
  }

  /** User-facing plan upgrade confirmation. Sent when a user upgrades their instance plan. */
  async planUpgrade(input: {
    userId: string;
    oldPlanName: string;
    newPlanName: string;
    oldPriceNgn: number;
    newPriceNgn: number;
  }) {
    const user = await UserModel.findOne({ _id: input.userId });
    if (!user) return;
    const settings = await NotificationSettingsModel.findOne({ userId: input.userId });
    const tpl = planUpgradeEmail({
      name: user.name,
      oldPlanName: input.oldPlanName,
      newPlanName: input.newPlanName,
      oldPriceNgn: input.oldPriceNgn,
      newPriceNgn: input.newPriceNgn,
    });
    await this.deliverInApp(
      input.userId,
      'subscription.plan_upgrade',
      tpl.subject,
      `Plan upgraded to ${input.newPlanName}`,
      { newPlanName: input.newPlanName },
    );
    if (settings?.emailInstanceAlerts !== false) {
      try {
        await this.mail.send({ to: user.email, ...tpl });
      } catch (err) {
        this.logger.error(`plan upgrade email failed for ${input.userId}: ${err}`);
      }
    }
  }

  async expiryReminder(input: {
    userId: string;
    hostname: string;
    planName: string;
    expiresAt: Date;
    dashboardUrl: string;
  }) {
    const user = await UserModel.findOne({ _id: input.userId });
    if (!user) return;
    const settings = await NotificationSettingsModel.findOne({ userId: input.userId });
    const tpl = expiryReminderEmail({
      name: user.name,
      hostname: input.hostname,
      planName: input.planName,
      expiresAt: input.expiresAt,
      dashboardUrl: input.dashboardUrl,
    });
    await this.deliverInApp(
      input.userId,
      'subscription.expiry_reminder',
      tpl.subject,
      `Your plan for ${input.hostname} expires on ${input.expiresAt.toLocaleDateString()}`,
      { hostname: input.hostname, planName: input.planName, expiresAt: input.expiresAt },
    );
    if (settings?.emailBillingAlerts !== false) {
      try {
        await this.mail.send({ to: user.email, ...tpl });
      } catch (err) {
        this.logger.error(`expiry reminder email failed for ${input.userId}: ${err}`);
      }
    }
  }

  async instanceStatus(instanceId: string) {
    const instance = await InstanceModel.findOne({ _id: instanceId });
    if (!instance) return;
    const user = await UserModel.findOne({ _id: instance.userId });
    const settings = user ? await NotificationSettingsModel.findOne({ userId: user.id }) : null;
    await this.realtime.instanceStatus(instance.id, instance.userId, instance.status);
    const tpl = instanceStatusEmail(instance.hostname, instance.status);
    await this.deliverInApp(instance.userId, 'instance.status', tpl.subject, tpl.text);
    if (settings?.emailInstanceAlerts !== false && user) {
      try {
        await this.mail.send({ to: user.email, ...tpl });
      } catch (err) {
        this.logger.error(`instance status email failed for ${instanceId}: ${err}`);
      }
    }
  }

  async paymentFailed(userId: string, hostname: string, graceEndsAt: Date) {
    const tpl = paymentFailedEmail(hostname, graceEndsAt);
    await this.deliverInApp(userId, 'billing.failed', tpl.subject, tpl.text);
    const user = await UserModel.findOne({ _id: userId });
    const settings = user ? await NotificationSettingsModel.findOne({ userId: user.id }) : null;
    if (settings?.emailBillingAlerts !== false && user) {
      try {
        await this.mail.send({ to: user.email, ...tpl });
      } catch (err) {
        this.logger.error(`payment failed email error for ${userId}: ${err}`);
      }
    }
  }

  async suspended(userId: string, hostname: string) {
    const tpl = suspensionEmail(hostname);
    await this.deliverInApp(userId, 'instance.suspended', tpl.subject, tpl.text);
    const user = await UserModel.findOne({ _id: userId });
    if (user) {
      try {
        await this.mail.send({ to: user.email, ...tpl });
      } catch (err) {
        this.logger.error(`suspended email error for ${userId}: ${err}`);
      }
    }
  }

  /** AUP enforcement notice: an instance or the whole account was suspended. */
  async abuseSuspended(userId: string, hostname: string | null) {
    const tpl = abuseSuspensionEmail(hostname);
    await this.deliverInApp(userId, 'abuse.suspended', tpl.subject, tpl.text);
    const user = await UserModel.findOne({ _id: userId });
    if (user) {
      try {
        await this.mail.send({ to: user.email, ...tpl });
      } catch (err) {
        this.logger.error(`abuse suspended email error for ${userId}: ${err}`);
      }
    }
  }

  /**
   * Security/AUP quarantine suspension notice. The instance was contained by a
   * node watchdog after a breakout, or manually quarantined by an operator.
   * `appealDeadline` is null for indefinite (admin-lifted) quarantines.
   */
  async securityQuarantined(input: {
    userId: string;
    instanceHostname: string;
    reason: string;
    appealDeadline: Date | null;
  }) {
    const tpl = quarantineSuspensionEmail(
      input.instanceHostname,
      input.reason,
      input.appealDeadline,
    );
    await this.deliverInApp(input.userId, 'security.quarantine', tpl.subject, tpl.text, {
      instanceHostname: input.instanceHostname,
      reason: input.reason,
      appealDeadline: input.appealDeadline ? input.appealDeadline.toISOString() : null,
    });
    const user = await UserModel.findOne({ _id: input.userId });
    const settings = user ? await NotificationSettingsModel.findOne({ userId: user.id }) : null;
    if (settings?.emailInstanceAlerts !== false && user) {
      try {
        await this.mail.send({ to: user.email, ...tpl });
      } catch (err) {
        this.logger.error(`security quarantine email error for ${input.userId}: ${err}`);
      }
    }
  }

  async list(userId: string, unreadOnly = false) {
    return NotificationModel.find({
      userId,
      ...(unreadOnly ? { readAt: null } : {}),
    })
      .sort({ createdAt: -1 })
      .limit(50);
  }

  async markRead(userId: string, id: string) {
    await NotificationModel.updateMany({ _id: id, userId }, { $set: { readAt: new Date() } });
    return { message: 'ok' };
  }
}
