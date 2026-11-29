import { Injectable, NotFoundException, BadRequestException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { ConfigService } from '@nestjs/config';
import {
  BreachNotificationDocument,
  UserDocument,
  LegalAuditLogDocument,
  LegalAuditEventType,
  BreachSeverity,
  BreachStatus,
} from '@nairacloud/mongoose';
import { MailService } from '../mail/mail.service';
import { breachNotificationDpaEmail, breachNotificationUserEmail } from '../mail/templates';

export interface CreateBreachInput {
  title: string;
  description: string;
  severity: BreachSeverity;
  personalDataAffected: boolean;
  dataCategories?: string[];
  estimatedSubjects?: number;
  detectedAt?: Date;
}

@Injectable()
export class BreachNotificationService {
  private readonly dpaEmail = 'dpo@nairacloud.xyz';
  private readonly notificationDeadlineHours = 72;

  constructor(
    @InjectModel('BreachNotification')
    private readonly breachModel: Model<BreachNotificationDocument>,
    @InjectModel('User') private readonly userModel: Model<UserDocument>,
    @InjectModel('LegalAuditLog') private readonly auditLogModel: Model<LegalAuditLogDocument>,
    private readonly config: ConfigService,
    private readonly mailService: MailService,
  ) {}

  async createBreach(
    input: CreateBreachInput,
    reporterId: string,
    ip?: string,
    userAgent?: string,
  ) {
    const breach = await this.breachModel.create({
      ...input,
      detectedAt: input.detectedAt || new Date(),
      status: 'detected',
      reportedBy: reporterId,
    });

    await this.auditLogModel.create({
      userId: reporterId,
      eventType: LegalAuditEventType.BREACH_DETECTED,
      details: { breachId: breach._id, severity: breach.severity },
      ip,
      userAgent,
    });

    if (input.severity === 'critical' || input.severity === 'high') {
      await this.scheduleDpaNotification(breach._id);
    }

    return breach;
  }

  async getBreach(breachId: string) {
    const breach = await this.breachModel.findById(breachId).lean();
    if (!breach) throw new NotFoundException('Breach not found');
    return breach;
  }

  async listBreaches(filters: { status?: BreachStatus; severity?: BreachSeverity } = {}) {
    const query: any = {};
    if (filters.status) query.status = filters.status;
    if (filters.severity) query.severity = filters.severity;
    return this.breachModel.find(query).sort({ detectedAt: -1 }).lean();
  }

  async updateBreach(breachId: string, updates: Partial<any>, actorId: string) {
    const breach = await this.breachModel.findByIdAndUpdate(breachId, updates, { new: true });
    if (!breach) throw new NotFoundException('Breach not found');

    await this.auditLogModel.create({
      userId: actorId,
      eventType: this.getAuditEventForStatus(breach.status),
      details: { breachId, updates },
    });

    return breach;
  }

  async containBreach(breachId: string, containmentActions: string[], actorId: string) {
    return this.updateBreach(
      breachId,
      {
        status: 'contained',
        containmentActions,
      },
      actorId,
    );
  }

  async notifyDpa(breachId: string, actorId: string, dpaReference?: string) {
    const breach = await this.breachModel.findByIdAndUpdate(
      breachId,
      {
        status: 'notified-dpa',
        dpaNotifiedAt: new Date(),
        dpaReference,
      },
      { new: true },
    );
    if (!breach) throw new NotFoundException('Breach not found');

    await this.sendDpaNotification(breach);
    await this.auditLogModel.create({
      userId: actorId,
      eventType: LegalAuditEventType.BREACH_NOTIFIED_DPA,
      details: { breachId, dpaReference },
    });

    return breach;
  }

  async notifyUsers(breachId: string, actorId: string, channels: string[] = ['email']) {
    const breach = await this.breachModel.findById(breachId);
    if (!breach) throw new NotFoundException('Breach not found');
    if (!breach.personalDataAffected) throw new BadRequestException('No personal data affected');

    const users = await this.getAffectedUsers(breach);
    for (const user of users) {
      await this.sendUserNotification(user, breach, channels);
    }

    breach.status = 'notified-users';
    breach.usersNotifiedAt = new Date();
    breach.notificationChannels = channels;
    await breach.save();

    await this.auditLogModel.create({
      userId: actorId,
      eventType: LegalAuditEventType.BREACH_NOTIFIED_USERS,
      details: { breachId, userCount: users.length, channels },
    });

    return { notified: users.length };
  }

  async resolveBreach(
    breachId: string,
    rootCause: string,
    preventionMeasures: string[],
    actorId: string,
  ) {
    const breach = await this.breachModel.findByIdAndUpdate(
      breachId,
      {
        status: 'resolved',
        resolvedAt: new Date(),
        rootCause,
        preventionMeasures,
      },
      { new: true },
    );
    if (!breach) throw new NotFoundException('Breach not found');

    await this.auditLogModel.create({
      userId: actorId,
      eventType: LegalAuditEventType.BREACH_RESOLVED,
      details: { breachId, rootCause, preventionMeasures },
    });

    return breach;
  }

  async checkOverdueNotifications() {
    const overdue = await this.breachModel
      .find({
        status: { $in: ['detected', 'contained', 'investigating'] },
        personalDataAffected: true,
        dpaNotifiedAt: { $exists: false },
        detectedAt: { $lt: new Date(Date.now() - this.notificationDeadlineHours * 60 * 60 * 1000) },
      })
      .lean();

    for (const breach of overdue as Array<{ _id: any }>) {
      await this.notifyDpa(breach._id.toString(), 'system');
    }

    return overdue.length;
  }

  private async scheduleDpaNotification(breachId: string) {
    const delayMs = Math.min(30 * 60 * 1000, (this.notificationDeadlineHours * 60 * 60 * 1000) / 2);
    setTimeout(async () => {
      const breach = await this.breachModel.findById(breachId);
      if (breach && !breach.dpaNotifiedAt && breach.personalDataAffected) {
        await this.notifyDpa(breachId, 'system');
      }
    }, delayMs);
  }

  private async sendDpaNotification(breach: any) {
    const template = `
DATA BREACH NOTIFICATION (GDPR Art. 33 / NDPR Sec. 2.10)

Incident ID: ${breach._id}
Title: ${breach.title}
Severity: ${breach.severity}
Detected: ${breach.detectedAt.toISOString()}
Personal Data Affected: ${breach.personalDataAffected ? 'YES' : 'NO'}
Data Categories: ${breach.dataCategories?.join(', ') || 'N/A'}
Estimated Subjects: ${breach.estimatedSubjects || 'Unknown'}

Description:
${breach.description}

Containment Actions:
${breach.containmentActions?.join('\n') || 'None yet'}

Contact: ${this.dpaEmail}
    `.trim();

    await this.mailService.send({
      to: this.dpaEmail,
      ...breachNotificationDpaEmail({
        incidentId: breach._id.toString(),
        title: breach.title,
        severity: breach.severity,
        detectedAt: breach.detectedAt.toISOString(),
        personalDataAffected: breach.personalDataAffected,
        dataCategories: breach.dataCategories || [],
        estimatedSubjects: breach.estimatedSubjects || 0,
        description: breach.description,
        containmentActions: breach.containmentActions || [],
      }),
    });
  }

  private async getAffectedUsers(breach: any) {
    return this.userModel
      .find({ deletedAt: { $exists: false } })
      .select('email name')
      .lean();
  }

  private async sendUserNotification(user: any, breach: any, channels: string[]) {
    if (channels.includes('email') && user.email) {
      await this.mailService.send({
        to: user.email,
        ...breachNotificationUserEmail({
          userName: user.name || 'Customer',
          incidentTitle: breach.title,
          description: breach.description,
          detectedAt: breach.detectedAt.toISOString(),
          dataCategories: breach.dataCategories || [],
          actionsTaken: breach.containmentActions || [],
          contactEmail: this.dpaEmail,
        }),
      });
    }
  }

  private getAuditEventForStatus(status: BreachStatus): LegalAuditEventType {
    switch (status) {
      case 'notified-dpa':
        return LegalAuditEventType.BREACH_NOTIFIED_DPA;
      case 'notified-users':
        return LegalAuditEventType.BREACH_NOTIFIED_USERS;
      case 'resolved':
        return LegalAuditEventType.BREACH_RESOLVED;
      default:
        return LegalAuditEventType.BREACH_DETECTED;
    }
  }
}
