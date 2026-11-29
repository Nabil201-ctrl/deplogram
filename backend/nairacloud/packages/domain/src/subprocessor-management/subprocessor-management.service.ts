import { Injectable, NotFoundException, BadRequestException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { ConfigService } from '@nestjs/config';
import {
  SubprocessorDocument,
  SubprocessorObjectionDocument,
  UserDocument,
  LegalAuditLogDocument,
  LegalAuditEventType,
} from '@nairacloud/mongoose';
import { MailService } from '../mail/mail.service';
import {
  subprocessorNotificationEmail,
  subprocessorObjectionReminderEmail,
} from '../mail/templates';

export interface SubprocessorData {
  name: string;
  legalEntity: string;
  purpose: string;
  location: string;
  transferMechanism: string;
  certifications: string[];
  dpAddendumSigned: boolean;
  dpAddendumDate?: Date;
}

@Injectable()
export class SubprocessorManagementService {
  private readonly objectionPeriodDays = 30;

  constructor(
    @InjectModel('Subprocessor') private readonly subprocessorModel: Model<SubprocessorDocument>,
    @InjectModel('SubprocessorObjection')
    private readonly objectionModel: Model<SubprocessorObjectionDocument>,
    @InjectModel('User') private readonly userModel: Model<UserDocument>,
    @InjectModel('LegalAuditLog') private readonly auditLogModel: Model<LegalAuditLogDocument>,
    private readonly config: ConfigService,
    private readonly mailService: MailService,
  ) {}

  async createSubprocessor(data: SubprocessorData, actorId: string) {
    const noticeSentAt = new Date();
    const objectionDeadline = new Date(Date.now() + this.objectionPeriodDays * 24 * 60 * 60 * 1000);

    const subprocessor = await this.subprocessorModel.create({
      ...data,
      isActive: true,
      addedAt: new Date(),
      noticeSentAt,
      objectionDeadline,
    });

    await this.auditLogModel.create({
      userId: actorId,
      eventType: LegalAuditEventType.SUBPROCESSOR_ADDED,
      details: { subprocessorId: subprocessor._id, name: data.name },
    });

    await this.notifyUsersOfNewSubprocessor(subprocessor);

    return subprocessor;
  }

  async getSubprocessors(activeOnly = true) {
    return this.subprocessorModel
      .find(activeOnly ? { isActive: true } : {})
      .sort({ addedAt: -1 })
      .lean();
  }

  async getSubprocessor(id: string) {
    const sub = await this.subprocessorModel.findById(id).lean();
    if (!sub) throw new NotFoundException('Subprocessor not found');
    return sub;
  }

  async updateSubprocessor(id: string, updates: Partial<SubprocessorData>, actorId: string) {
    const sub = await this.subprocessorModel.findByIdAndUpdate(id, updates, { new: true });
    if (!sub) throw new NotFoundException('Subprocessor not found');
    return sub;
  }

  async deactivateSubprocessor(id: string, actorId: string) {
    const sub = await this.subprocessorModel.findByIdAndUpdate(
      id,
      { isActive: false, removedAt: new Date() },
      { new: true },
    );
    if (!sub) throw new NotFoundException('Subprocessor not found');

    await this.auditLogModel.create({
      userId: actorId,
      eventType: LegalAuditEventType.SUBPROCESSOR_REMOVED,
      details: { subprocessorId: id, name: sub.name },
    });

    return sub;
  }

  async submitObjection(userId: string, subprocessorId: string, reason: string) {
    const sub = await this.subprocessorModel.findById(subprocessorId);
    if (!sub || !sub.isActive) throw new NotFoundException('Subprocessor not found or inactive');

    if (new Date() > sub.objectionDeadline) {
      throw new BadRequestException('Objection period has ended');
    }

    const existing = await this.objectionModel.findOne({ userId, subprocessorId });
    if (existing) throw new BadRequestException('Objection already submitted');

    const objection = await this.objectionModel.create({
      subprocessorId,
      userId,
      reason,
      status: 'pending',
    });

    await this.auditLogModel.create({
      userId,
      eventType: LegalAuditEventType.SUBPROCESSOR_OBJECTION,
      details: { subprocessorId, objectionId: objection._id, reason },
    });

    return objection;
  }

  async getUserObjections(userId: string) {
    return this.objectionModel.find({ userId }).populate('subprocessorId').lean();
  }

  async getSubprocessorObjections(subprocessorId: string) {
    return this.objectionModel.find({ subprocessorId }).populate('userId').lean();
  }

  async resolveObjection(
    objectionId: string,
    status: 'accepted' | 'rejected' | 'resolved',
    actorId: string,
  ) {
    const objection = await this.objectionModel.findByIdAndUpdate(
      objectionId,
      { status, resolvedAt: new Date() },
      { new: true },
    );
    if (!objection) throw new NotFoundException('Objection not found');

    await this.auditLogModel.create({
      userId: actorId,
      eventType: LegalAuditEventType.SUBPROCESSOR_OBJECTION,
      details: { objectionId, status },
    });

    return objection;
  }

  async notifyUsersOfNewSubprocessor(subprocessor: any) {
    const users = await this.userModel
      .find({ deletedAt: { $exists: false }, emailVerifiedAt: { $exists: true } })
      .select('email name')
      .lean();

    const objectionUrl = `${this.config.get('APP_URL')}/legal/subprocessors/${subprocessor._id}/object`;

    for (const user of users) {
      const emailContent = subprocessorNotificationEmail({
        userName: user.name || 'Customer',
        subprocessorName: subprocessor.name,
        purpose: subprocessor.purpose,
        location: subprocessor.location,
        transferMechanism: subprocessor.transferMechanism,
        objectionDeadline: subprocessor.objectionDeadline.toISOString().split('T')[0],
        objectionUrl,
      });
      await this.mailService.send({ to: user.email, ...emailContent });
    }
  }

  async sendObjectionReminder() {
    const pendingSubprocessors = await this.subprocessorModel
      .find({
        isActive: true,
        objectionDeadline: { $gt: new Date(), $lt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000) },
      })
      .lean();

    for (const sub of pendingSubprocessors) {
      const objections = await this.objectionModel.countDocuments({
        subprocessorId: sub._id,
        status: 'pending',
      });
      if (objections === 0) continue;

      const emailContent = subprocessorObjectionReminderEmail({
        subprocessorName: sub.name,
        pendingObjections: objections,
        deadline: sub.objectionDeadline.toISOString().split('T')[0],
      });
      await this.mailService.send({
        to: this.config.get('DPO_EMAIL') || 'dpo@nairacloud.xyz',
        ...emailContent,
      });
    }
  }
}
