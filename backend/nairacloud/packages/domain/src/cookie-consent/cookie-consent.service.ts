import { Injectable, BadRequestException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import * as crypto from 'crypto';
import { CookieConsentDocument } from '@nairacloud/mongoose';
import { LegalAuditLogDocument, LegalAuditEventType } from '@nairacloud/mongoose';

export interface ConsentCategories {
  essential: boolean;
  analytics: boolean;
  preferences: boolean;
  marketing: boolean;
}

export interface ConsentRecord {
  id: string;
  userId?: string;
  sessionId?: string;
  categories: ConsentCategories;
  bannerVersion: string;
  consentAt: Date;
  withdrawnAt?: Date;
}

@Injectable()
export class CookieConsentService {
  private readonly bannerVersion = '1.0.0';
  private readonly ipHashSalt = 'nairacloud-cookie-consent-salt';

  constructor(
    @InjectModel('CookieConsent') private readonly consentModel: Model<CookieConsentDocument>,
    @InjectModel('LegalAuditLog') private readonly auditLogModel: Model<LegalAuditLogDocument>,
  ) {}

  async recordConsent(
    categories: Partial<ConsentCategories>,
    options: {
      userId?: string;
      sessionId?: string;
      ip?: string;
      userAgent?: string;
      requestId?: string;
    },
  ): Promise<ConsentRecord> {
    const fullCategories: ConsentCategories = {
      essential: true,
      analytics: categories.analytics ?? false,
      preferences: categories.preferences ?? false,
      marketing: categories.marketing ?? false,
    };

    const ipHash = options.ip ? this.hashIp(options.ip) : undefined;

    let consent: any;
    if (options.userId) {
      consent = await this.consentModel.findOneAndUpdate(
        { userId: options.userId },
        {
          userId: options.userId,
          sessionId: options.sessionId,
          ...fullCategories,
          bannerVersion: this.bannerVersion,
          ipHash,
          userAgent: options.userAgent,
          consentAt: new Date(),
          withdrawnAt: null,
        },
        { upsert: true, new: true },
      );
    } else if (options.sessionId) {
      consent = await this.consentModel.findOneAndUpdate(
        { sessionId: options.sessionId, userId: { $exists: false } },
        {
          sessionId: options.sessionId,
          ...fullCategories,
          bannerVersion: this.bannerVersion,
          ipHash,
          userAgent: options.userAgent,
          consentAt: new Date(),
          withdrawnAt: null,
        },
        { upsert: true, new: true },
      );
    } else {
      throw new BadRequestException('Either userId or sessionId required');
    }

    await this.auditLogModel.create({
      userId: options.userId,
      eventType: LegalAuditEventType.COOKIES_ACCEPTED,
      documentType: 'cookies',
      documentVersion: this.bannerVersion,
      details: { categories: fullCategories, sessionId: options.sessionId },
      ip: options.ip,
      userAgent: options.userAgent,
      requestId: options.requestId,
    });

    return this.toRecord(consent);
  }

  async withdrawConsent(
    identifier: { userId?: string; sessionId?: string },
    options: { ip?: string; userAgent?: string; requestId?: string },
  ): Promise<ConsentRecord> {
    const query: any = {};
    if (identifier.userId) query.userId = identifier.userId;
    else if (identifier.sessionId) query.sessionId = identifier.sessionId;
    else throw new BadRequestException('Either userId or sessionId required');

    const consent = await this.consentModel.findOneAndUpdate(
      query,
      {
        analytics: false,
        preferences: false,
        marketing: false,
        withdrawnAt: new Date(),
      },
      { new: true },
    );

    if (!consent) {
      throw new BadRequestException('Consent record not found');
    }

    await this.auditLogModel.create({
      userId: identifier.userId,
      eventType: LegalAuditEventType.COOKIES_WITHDRAWN,
      documentType: 'cookies',
      documentVersion: this.bannerVersion,
      details: { sessionId: identifier.sessionId },
      ip: options.ip,
      userAgent: options.userAgent,
      requestId: options.requestId,
    });

    return this.toRecord(consent);
  }

  async getConsent(identifier: {
    userId?: string;
    sessionId?: string;
  }): Promise<ConsentRecord | null> {
    const query: any = {};
    if (identifier.userId) query.userId = identifier.userId;
    else if (identifier.sessionId) query.sessionId = identifier.sessionId;
    else return null;

    const consent = await this.consentModel.findOne(query).lean();
    return consent ? this.toRecord(consent) : null;
  }

  async getConsentForRequest(
    userId: string | undefined,
    sessionId: string | undefined,
    headers: Record<string, any>,
  ): Promise<ConsentCategories> {
    const optOutHeader = headers['x-cookie-consent'];
    if (optOutHeader === 'essential-only') {
      return { essential: true, analytics: false, preferences: false, marketing: false };
    }

    const consent = await this.getConsent({ userId, sessionId });
    if (!consent) {
      return { essential: true, analytics: false, preferences: false, marketing: false };
    }

    if (consent.withdrawnAt) {
      return { essential: true, analytics: false, preferences: false, marketing: false };
    }

    return {
      essential: consent.categories.essential,
      analytics: consent.categories.analytics,
      preferences: consent.categories.preferences,
      marketing: consent.categories.marketing,
    };
  }

  async mergeSessionToUser(sessionId: string, userId: string): Promise<void> {
    const sessionConsent = await this.consentModel.findOne({
      sessionId,
      userId: { $exists: false },
    });
    if (!sessionConsent) return;

    const userConsent = await this.consentModel.findOne({ userId });
    if (userConsent) {
      userConsent.analytics = sessionConsent.analytics || userConsent.analytics;
      userConsent.preferences = sessionConsent.preferences || userConsent.preferences;
      userConsent.marketing = sessionConsent.marketing || userConsent.marketing;
      userConsent.consentAt =
        sessionConsent.consentAt < userConsent.consentAt
          ? sessionConsent.consentAt
          : userConsent.consentAt;
      await userConsent.save();
      await sessionConsent.deleteOne();
    } else {
      sessionConsent.userId = userId;
      await sessionConsent.save();
    }
  }

  getBannerVersion(): string {
    return this.bannerVersion;
  }

  private hashIp(ip: string): string {
    return crypto.createHmac('sha256', this.ipHashSalt).update(ip).digest('hex');
  }

  private toRecord(doc: any): ConsentRecord {
    return {
      id: doc._id,
      userId: doc.userId,
      sessionId: doc.sessionId,
      categories: {
        essential: doc.essential,
        analytics: doc.analytics,
        preferences: doc.preferences,
        marketing: doc.marketing,
      },
      bannerVersion: doc.bannerVersion,
      consentAt: doc.consentAt,
      withdrawnAt: doc.withdrawnAt,
    };
  }
}
