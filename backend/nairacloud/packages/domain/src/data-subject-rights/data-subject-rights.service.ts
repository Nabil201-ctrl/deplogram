import {
  Injectable,
  BadRequestException,
  NotFoundException,
  ForbiddenException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import * as crypto from 'crypto';
import { ConfigService } from '@nestjs/config';
import {
  DataSubjectRequestDocument,
  UserDocument,
  OrganizationDocument,
  InstanceDocument,
  AuditLogDocument,
  LegalAuditLogDocument,
  LegalAuditEventType,
  DataSubjectRequestType,
  DataSubjectRequestStatus,
} from '@nairacloud/mongoose';
import { MailService } from '../mail/mail.service';
import { dsarVerificationEmail } from '../mail/templates';
import { MongooseService } from '@nairacloud/mongoose';

export interface DataExportResult {
  user: any;
  organizations: any[];
  instances: any[];
  sshKeys: any[];
  apiKeys: any[];
  billing: any[];
  usage: any[];
  support: any[];
  auditLogs: any[];
  consentRecords: any[];
}

@Injectable()
export class DataSubjectRightsService {
  private readonly verificationTokenTtlHours = 24;
  private readonly maxExportSizeMb = 100;

  constructor(
    @InjectModel('DataSubjectRequest')
    private readonly dsarModel: Model<DataSubjectRequestDocument>,
    @InjectModel('User') private readonly userModel: Model<UserDocument>,
    @InjectModel('Organization') private readonly orgModel: Model<OrganizationDocument>,
    @InjectModel('Instance') private readonly instanceModel: Model<InstanceDocument>,
    @InjectModel('AuditLog') private readonly auditLogModel: Model<AuditLogDocument>,
    @InjectModel('LegalAuditLog') private readonly legalAuditLogModel: Model<LegalAuditLogDocument>,
    private readonly config: ConfigService,
    private readonly mailService: MailService,
    private readonly mongoose: MongooseService,
  ) {}

  async submitRequest(
    userId: string,
    type: DataSubjectRequestType,
    requestData: Record<string, any> = {},
    ip?: string,
    userAgent?: string,
    requestId?: string,
  ) {
    const verificationToken = crypto.randomBytes(32).toString('hex');
    const verificationExpiresAt = new Date(
      Date.now() + this.verificationTokenTtlHours * 60 * 60 * 1000,
    );

    const dsar = await this.dsarModel.create({
      userId,
      type,
      status: 'verifying',
      requestData,
      verificationToken,
      verificationExpiresAt,
      ip,
      userAgent,
    });

    await this.legalAuditLogModel.create({
      userId,
      eventType: LegalAuditEventType.DSAR_SUBMITTED,
      details: { requestType: type, requestId: dsar._id },
      ip,
      userAgent,
      requestId,
    });

    await this.sendVerificationEmail(userId, verificationToken, type);

    return { requestId: dsar._id, status: 'verifying', message: 'Verification email sent' };
  }

  async verifyRequest(
    verificationToken: string,
    ip?: string,
    userAgent?: string,
    requestId?: string,
  ) {
    const dsar = await this.dsarModel.findOne({
      verificationToken,
      verificationExpiresAt: { $gt: new Date() },
    });
    if (!dsar) {
      throw new BadRequestException('Invalid or expired verification token');
    }

    dsar.status = 'processing';
    dsar.verifiedAt = new Date();
    dsar.verificationToken = undefined;
    dsar.verificationExpiresAt = undefined;
    await dsar.save();

    await this.legalAuditLogModel.create({
      userId: dsar.userId,
      eventType: LegalAuditEventType.DSAR_VERIFIED,
      details: { requestType: dsar.type, requestId: dsar._id },
      ip,
      userAgent,
      requestId,
    });

    await this.processRequest(dsar);

    return { requestId: dsar._id, status: dsar.status };
  }

  async getRequestStatus(userId: string, requestId: string) {
    const dsar = await this.dsarModel.findOne({ _id: requestId, userId }).lean();
    if (!dsar) throw new NotFoundException('Request not found');
    return dsar;
  }

  async listUserRequests(userId: string) {
    return this.dsarModel.find({ userId }).sort({ createdAt: -1 }).lean();
  }

  async cancelRequest(userId: string, requestId: string) {
    const dsar = await this.dsarModel.findOneAndUpdate(
      { _id: requestId, userId, status: { $in: ['pending', 'verifying'] } },
      { status: 'cancelled' },
      { new: true },
    );
    if (!dsar) throw new BadRequestException('Cannot cancel request in current state');
    return dsar;
  }

  private async processRequest(dsar: any) {
    try {
      switch (dsar.type) {
        case 'access':
        case 'portability':
          await this.handleAccessPortability(dsar);
          break;
        case 'rectification':
          await this.handleRectification(dsar);
          break;
        case 'erasure':
          await this.handleErasure(dsar);
          break;
        case 'restriction':
          await this.handleRestriction(dsar);
          break;
        case 'objection':
          await this.handleObjection(dsar);
          break;
        case 'withdraw-consent':
          await this.handleWithdrawConsent(dsar);
          break;
      }

      dsar.status = 'completed';
      dsar.completedAt = new Date();
      await dsar.save();

      await this.legalAuditLogModel.create({
        userId: dsar.userId,
        eventType: LegalAuditEventType.DSAR_COMPLETED,
        details: { requestType: dsar.type, requestId: dsar._id },
      });
    } catch (error: unknown) {
      dsar.status = 'rejected';
      dsar.rejectedReason = error instanceof Error ? error.message : String(error);
      await dsar.save();

      await this.legalAuditLogModel.create({
        userId: dsar.userId,
        eventType: LegalAuditEventType.DSAR_REJECTED,
        details: {
          requestType: dsar.type,
          requestId: dsar._id,
          reason: error instanceof Error ? error.message : String(error),
        },
      });
    }
  }

  private async handleAccessPortability(dsar: any) {
    const exportData = await this.generateDataExport(dsar.userId);
    const fileName = `data-export-${dsar.userId}-${Date.now()}.json`;

    dsar.responseData = {
      downloadUrl: `/v1/legal/dsar/${dsar._id}/download`,
      fileName,
      size: JSON.stringify(exportData).length,
      expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
    };

    await this.storeExportFile(dsar._id, exportData);
  }

  private async handleRectification(dsar: any) {
    const { fields } = dsar.requestData;
    if (!fields || typeof fields !== 'object') {
      throw new BadRequestException('Rectification requires fields object');
    }

    const allowedFields = ['name', 'email'];
    const updates: any = {};
    for (const [key, value] of Object.entries(fields)) {
      if (allowedFields.includes(key)) updates[key] = value;
    }

    if (Object.keys(updates).length === 0) {
      throw new BadRequestException('No valid fields to update');
    }

    if (updates.email) {
      const existing = await this.userModel.findOne({
        email: updates.email,
        _id: { $ne: dsar.userId },
      });
      if (existing) throw new BadRequestException('Email already in use');
    }

    await this.userModel.findByIdAndUpdate(dsar.userId, updates);
    dsar.responseData = { updatedFields: Object.keys(updates) };
  }

  private async handleErasure(dsar: any) {
    const { confirmDelete, retainBilling } = dsar.requestData;
    if (!confirmDelete) throw new BadRequestException('Erasure requires explicit confirmation');

    const user = await this.userModel.findById(dsar.userId);
    if (!user) throw new NotFoundException('User not found');

    await this.anonymizeUserData(dsar.userId, retainBilling);
    dsar.responseData = { anonymized: true, retainedBilling: retainBilling ?? true };
  }

  private async handleRestriction(dsar: any) {
    const { restrictProcessing } = dsar.requestData;
    const user = await this.userModel.findById(dsar.userId);
    if (!user) throw new NotFoundException('User not found');

    user.status = restrictProcessing ? 'RESTRICTED' : 'ACTIVE';
    await user.save();
    dsar.responseData = { restricted: restrictProcessing };
  }

  private async handleObjection(dsar: any) {
    const { processingType } = dsar.requestData;
    if (processingType === 'analytics') {
      await this.legalAuditLogModel.create({
        userId: dsar.userId,
        eventType: LegalAuditEventType.OBJECTION_PROCESSED,
        details: { processingType: 'analytics' },
      });
      dsar.responseData = { analyticsOptOut: true };
    } else if (processingType === 'marketing') {
      dsar.responseData = { marketingOptOut: true };
    } else {
      throw new BadRequestException('Unsupported objection type');
    }
  }

  private async handleWithdrawConsent(dsar: any) {
    const { consentType } = dsar.requestData;
    await this.legalAuditLogModel.create({
      userId: dsar.userId,
      eventType: LegalAuditEventType.DSAR_COMPLETED,
      details: { requestType: 'withdraw-consent', consentType },
    });
    dsar.responseData = { withdrawn: true, consentType };
  }

  private async generateDataExport(userId: string): Promise<DataExportResult> {
    const [user, orgs, instances, sshKeys, apiKeys, billing, support, auditLogs, consentRecords] =
      await Promise.all([
        this.userModel.findById(userId).lean(),
        this.orgModel.find({ ownerId: userId }).lean(),
        this.instanceModel.find({ userId }).lean(),
        this.mongoose.connection.model('SshKey').find({ userId }).lean(),
        this.mongoose.connection.model('ApiKey').find({ userId }).lean(),
        this.mongoose.connection.model('Invoice').find({ userId }).lean(),
        this.mongoose.connection.model('SupportTicket').find({ userId }).lean(),
        this.auditLogModel.find({ userId }).sort({ timestamp: -1 }).limit(1000).lean(),
        this.mongoose.connection.model('CookieConsent').find({ userId }).lean(),
      ]);

    const instanceIds = instances.map((i: any) => i._id);
    const usage = await this.mongoose.connection
      .model('UsageMetric')
      .find({ instanceId: { $in: instanceIds } })
      .lean();

    return {
      user: this.sanitizeUser(user),
      organizations: orgs,
      instances,
      sshKeys: sshKeys.map((k) => ({ ...k, publicKey: undefined, fingerprint: k.fingerprint })),
      apiKeys: apiKeys.map((k) => ({ ...k, hashedKey: undefined, prefix: k.prefix })),
      billing,
      usage,
      support,
      auditLogs,
      consentRecords,
    };
  }

  private sanitizeUser(user: any) {
    if (!user) return null;
    const { passwordHash, twoFactorSecret, ...safe } = user;
    return safe;
  }

  private async storeExportFile(requestId: string, data: any) {
    await this.mongoose.connection
      .model('SystemSetting')
      .findOneAndUpdate(
        { key: `dsar_export_${requestId}` },
        { key: `dsar_export_${requestId}`, value: data, updatedAt: new Date() },
        { upsert: true },
      );
  }

  async downloadExport(userId: string, requestId: string) {
    const dsar = await this.dsarModel.findOne({ _id: requestId, userId });
    if (!dsar || dsar.status !== 'completed') throw new NotFoundException('Export not ready');

    const setting = await this.mongoose.connection
      .model('SystemSetting')
      .findOne({ key: `dsar_export_${requestId}` });
    if (!setting) throw new NotFoundException('Export file not found');

    return setting.value;
  }

  private async anonymizeUserData(userId: string, retainBilling: boolean) {
    await this.userModel.findByIdAndUpdate(userId, {
      email: `deleted-${userId}@nairacloud.local`,
      name: 'Deleted User',
      passwordHash: '',
      twoFactorSecret: '',
      deletedAt: new Date(),
      status: 'DELETED',
    });

    await this.mongoose.connection.model('RefreshToken').deleteMany({ userId });
    await this.mongoose.connection.model('ApiKey').deleteMany({ userId });
    await this.mongoose.connection.model('SshKey').deleteMany({ userId });
    await this.mongoose.connection.model('CookieConsent').deleteMany({ userId });

    const instances = await this.instanceModel.find({ userId });
    for (const inst of instances) {
      await this.instanceModel.findByIdAndUpdate(inst._id, {
        userId: null,
        status: 'DELETED',
        deletedAt: new Date(),
      });
    }

    if (!retainBilling) {
      await this.mongoose.connection.model('Invoice').deleteMany({ userId });
      await this.mongoose.connection.model('Payment').deleteMany({ userId });
      await this.mongoose.connection.model('Wallet').findOneAndUpdate({ userId }, { balance: 0 });
    }
  }

  private async sendVerificationEmail(userId: string, token: string, type: DataSubjectRequestType) {
    const user = await this.userModel.findById(userId);
    if (!user?.email) return;

    const verifyUrl = `${this.config.get('APP_URL')}/legal/dsar/verify?token=${token}`;
    await this.mailService.send({
      to: user.email,
      ...dsarVerificationEmail({ verifyUrl, type, expiresHours: this.verificationTokenTtlHours }),
    });
  }
}
