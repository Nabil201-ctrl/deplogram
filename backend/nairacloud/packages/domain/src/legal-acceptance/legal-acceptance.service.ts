import { Injectable, BadRequestException, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { ConfigService } from '@nestjs/config';
import {
  LegalAcceptanceDocument,
  LegalVersionDocument,
  LegalDocumentType,
  LegalAcceptanceMethod,
} from '@nairacloud/mongoose';
import { LegalAuditLogDocument, LegalAuditEventType } from '@nairacloud/mongoose';

export interface AcceptanceResult {
  accepted: boolean;
  documentType: LegalDocumentType;
  version: string;
  requiresReacceptance: boolean;
}

@Injectable()
export class LegalAcceptanceService {
  private readonly currentVersions: Record<LegalDocumentType, string> = {
    terms: '1.0.0',
    privacy: '1.0.0',
    cookies: '1.0.0',
    'acceptable-use': '1.0.0',
    dpa: '1.0.0',
  };

  constructor(
    @InjectModel('LegalAcceptance')
    private readonly acceptanceModel: Model<LegalAcceptanceDocument>,
    @InjectModel('LegalVersion') private readonly versionModel: Model<LegalVersionDocument>,
    @InjectModel('LegalAuditLog') private readonly auditLogModel: Model<LegalAuditLogDocument>,
    private readonly config: ConfigService,
  ) {}

  async accept(
    userId: string,
    documentType: LegalDocumentType,
    version: string,
    method: LegalAcceptanceMethod = 'signup',
    ip?: string,
    userAgent?: string,
    requestId?: string,
  ): Promise<AcceptanceResult> {
    const currentVersion = this.currentVersions[documentType];
    if (version !== currentVersion) {
      throw new BadRequestException(
        `Invalid version for ${documentType}. Current: ${currentVersion}`,
      );
    }

    const existing = await this.acceptanceModel
      .findOne({ userId, documentType })
      .sort({ acceptedAt: -1 });
    if (existing && existing.version === version) {
      return {
        accepted: true,
        documentType,
        version,
        requiresReacceptance: false,
      };
    }

    await this.acceptanceModel.create({
      userId,
      documentType,
      version,
      method,
      ip,
      userAgent,
    });

    await this.auditLogModel.create({
      userId,
      eventType: this.getAuditEventType(documentType),
      documentType,
      documentVersion: version,
      ip,
      userAgent,
      requestId,
    });

    const legalVersion = await this.versionModel.findOne({ documentType });
    const requiresReacceptance = legalVersion?.requiresReacceptance ?? false;

    return {
      accepted: true,
      documentType,
      version,
      requiresReacceptance,
    };
  }

  async acceptMultiple(
    userId: string,
    acceptances: Array<{ documentType: LegalDocumentType; version: string }>,
    method: LegalAcceptanceMethod = 'signup',
    ip?: string,
    userAgent?: string,
    requestId?: string,
  ): Promise<AcceptanceResult[]> {
    const results: AcceptanceResult[] = [];
    for (const { documentType, version } of acceptances) {
      results.push(
        await this.accept(userId, documentType, version, method, ip, userAgent, requestId),
      );
    }
    return results;
  }

  async getUserAcceptances(
    userId: string,
  ): Promise<Record<LegalDocumentType, { version: string; acceptedAt: Date } | null>> {
    const acceptances = await this.acceptanceModel
      .find({ userId })
      .sort({ documentType: 1, acceptedAt: -1 })
      .lean();

    const result: Record<LegalDocumentType, { version: string; acceptedAt: Date } | null> = {
      terms: null,
      privacy: null,
      cookies: null,
      'acceptable-use': null,
      dpa: null,
    };

    for (const acc of acceptances as unknown as Array<{
      documentType: LegalDocumentType;
      version: string;
      acceptedAt: Date;
    }>) {
      if (!result[acc.documentType]) {
        result[acc.documentType] = { version: acc.version, acceptedAt: acc.acceptedAt };
      }
    }

    return result;
  }

  async hasAcceptedLatest(userId: string, documentType: LegalDocumentType): Promise<boolean> {
    const currentVersion = this.currentVersions[documentType];
    const acceptance = await this.acceptanceModel
      .findOne({ userId, documentType, version: currentVersion })
      .lean();
    return !!acceptance;
  }

  async getPendingAcceptances(userId: string): Promise<LegalDocumentType[]> {
    const pending: LegalDocumentType[] = [];
    for (const [docType, version] of Object.entries(this.currentVersions)) {
      const hasAccepted = await this.hasAcceptedLatest(userId, docType as LegalDocumentType);
      if (!hasAccepted) {
        pending.push(docType as LegalDocumentType);
      }
    }
    return pending;
  }

  async forceReacceptance(
    documentType: LegalDocumentType,
    newVersion: string,
    requiresReacceptance = true,
  ): Promise<void> {
    this.currentVersions[documentType] = newVersion;

    await this.versionModel.findOneAndUpdate(
      { documentType },
      {
        documentType,
        version: newVersion,
        effectiveDate: new Date(),
        requiresReacceptance,
        publishedAt: new Date(),
      },
      { upsert: true, new: true },
    );

    await this.auditLogModel.create({
      eventType: LegalAuditEventType.LEGAL_VERSION_CHANGED,
      documentType,
      documentVersion: newVersion,
      details: { requiresReacceptance },
    });
  }

  async getCurrentVersions(): Promise<Record<LegalDocumentType, string>> {
    const versions = (await this.versionModel.find().lean()) as unknown as Array<{
      documentType: LegalDocumentType;
      version: string;
    }>;
    const result: Record<LegalDocumentType, string> = { ...this.currentVersions };
    for (const v of versions) {
      result[v.documentType] = v.version;
    }
    return result;
  }

  private getAuditEventType(documentType: LegalDocumentType): LegalAuditEventType {
    switch (documentType) {
      case 'terms':
        return LegalAuditEventType.TERMS_ACCEPTED;
      case 'privacy':
        return LegalAuditEventType.PRIVACY_ACCEPTED;
      case 'cookies':
        return LegalAuditEventType.COOKIES_ACCEPTED;
      case 'acceptable-use':
      case 'dpa':
        return LegalAuditEventType.TERMS_ACCEPTED; // Generic fallback
      default:
        return LegalAuditEventType.TERMS_ACCEPTED;
    }
  }
}
