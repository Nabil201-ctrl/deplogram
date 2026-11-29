import { Injectable, Logger } from '@nestjs/common';
import { AppError, randomToken } from '@nairacloud/common';
import * as argon2 from 'argon2';
import { PartnerProgramModel, PartnerUsageModel } from '@nairacloud/mongoose';

const PARTNER_TOKEN_PREFIX = 'nc_partner_';
const PARTNER_TOKEN_RAW_PREFIX = 'nc_partner_';

function sanitizeProgram(doc: any) {
  const out = doc.toObject ? doc.toObject() : doc;
  delete out.apiToken;
  return out;
}

@Injectable()
export class PartnersService {
  private readonly logger = new Logger(PartnersService.name);

  async list(q: { page: number; limit: number; search?: string } = { page: 1, limit: 20 }) {
    const { page, limit, search } = q;
    const match = search
      ? {
          $or: [
            { companyName: { $regex: search, $options: 'i' } },
            { contactEmail: { $regex: search, $options: 'i' } },
          ],
        }
      : {};
    const [total, rows] = await Promise.all([
      PartnerProgramModel.countDocuments(match),
      PartnerProgramModel.find(match)
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
    ]);
    return {
      items: rows.map((r) => ({
        ...sanitizeProgram(r),
        id: String(r._id),
      })),
      meta: { page, limit, total },
    };
  }

  async get(id: string) {
    const program = (await PartnerProgramModel.findOne({ _id: id }).lean()) as unknown as any;
    if (!program) throw new AppError('NOT_FOUND', 'Partner program not found', 404);
    return { ...sanitizeProgram(program), id: String(program._id) };
  }

  async create(
    input: {
      companyName: string;
      contactEmail: string;
      website?: string;
      tier?: 'standard' | 'premium' | 'enterprise';
      wholesaleDiscount?: number;
      rateCard?: Record<string, number>;
      maxInstances?: number;
    },
    createdBy: string,
  ) {
    const companyName = input.companyName.trim();
    const contactEmail = input.contactEmail.toLowerCase().trim();
    if (companyName.length < 2) {
      throw new AppError('VALIDATION_ERROR', 'Company name is required', 400);
    }
    if (!contactEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contactEmail)) {
      throw new AppError('VALIDATION_ERROR', 'Valid contact email is required', 400);
    }

    const discount = Number(input.wholesaleDiscount ?? 0);
    if (discount < 0 || discount > 1) {
      throw new AppError('VALIDATION_ERROR', 'Wholesale discount must be between 0 and 1', 400);
    }

    const clash = await PartnerProgramModel.findOne({
      $or: [{ companyName: { $regex: `^${companyName}$`, $options: 'i' } }],
    });
    if (clash) {
      throw new AppError('PARTNER_EXISTS', 'A partner with that company name already exists', 409);
    }

    const rawToken = PARTNER_TOKEN_RAW_PREFIX + randomToken(16);
    const apiTokenPrefix = rawToken.slice(0, 12);
    const hashedToken = await argon2.hash(rawToken);

    const program = await PartnerProgramModel.create({
      companyName,
      contactEmail,
      website: input.website?.trim() || null,
      tier: input.tier ?? 'standard',
      wholesaleDiscount: discount,
      rateCard: input.rateCard ? new Map(Object.entries(input.rateCard)) : undefined,
      maxInstances: input.maxInstances ?? 0,
      createdBy,
      apiTokenPrefix,
      apiToken: hashedToken,
    });

    const saved = (await PartnerProgramModel.findById(program._id).lean()) as any;
    this.logger.log(`Partner program created for ${companyName}`);
    return {
      ...sanitizeProgram(saved),
      id: String(saved._id),
      apiTokenPrefix,
      warning:
        'Store the raw partner token now. It will not be shown again. It has the form ' +
        `"${rawToken}" and must be used as Authorization: Bearer ${rawToken}.`,
    };
  }

  async update(
    id: string,
    input: {
      companyName?: string;
      contactEmail?: string;
      website?: string;
      tier?: 'standard' | 'premium' | 'enterprise';
      wholesaleDiscount?: number;
      rateCard?: Record<string, number>;
      maxInstances?: number;
    },
  ) {
    const program = await PartnerProgramModel.findOne({ _id: id });
    if (!program) throw new AppError('NOT_FOUND', 'Partner program not found', 404);

    if (input.companyName) {
      const name = input.companyName.trim();
      if (name.length < 2) {
        throw new AppError('VALIDATION_ERROR', 'Company name is required', 400);
      }
      program.companyName = name;
    }
    if (input.contactEmail) {
      const email = input.contactEmail.toLowerCase().trim();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        throw new AppError('VALIDATION_ERROR', 'Valid contact email is required', 400);
      }
      program.contactEmail = email;
    }
    if (input.website !== undefined) {
      program.website = input.website.trim() || null;
    }
    if (input.tier !== undefined) {
      program.tier = input.tier;
    }
    if (input.wholesaleDiscount !== undefined) {
      const discount = Number(input.wholesaleDiscount);
      if (discount < 0 || discount > 1) {
        throw new AppError('VALIDATION_ERROR', 'Wholesale discount must be between 0 and 1', 400);
      }
      program.wholesaleDiscount = discount;
    }
    if (input.rateCard !== undefined) {
      program.rateCard = new Map(Object.entries(input.rateCard));
    }
    if (input.maxInstances !== undefined) {
      program.maxInstances = Number(input.maxInstances);
    }
    program.updatedAt = new Date();
    await program.save();

    const saved = (await PartnerProgramModel.findById(id).lean()) as any;
    return { ...sanitizeProgram(saved), id: String(saved._id) };
  }

  async deactivate(id: string) {
    const program = await PartnerProgramModel.updateOne(
      { _id: id },
      { $set: { isActive: false, updatedAt: new Date() } },
    );
    if (program.modifiedCount === 0) {
      throw new AppError('NOT_FOUND', 'Partner program not found', 404);
    }
    return { message: 'Partner program deactivated', id };
  }

  async activate(id: string) {
    const program = await PartnerProgramModel.updateOne(
      { _id: id },
      { $set: { isActive: true, updatedAt: new Date() } },
    );
    if (program.modifiedCount === 0) {
      throw new AppError('NOT_FOUND', 'Partner program not found', 404);
    }
    return { message: 'Partner program activated', id };
  }

  async regenerateToken(id: string) {
    const program = await PartnerProgramModel.findOne({ _id: id });
    if (!program) throw new AppError('NOT_FOUND', 'Partner program not found', 404);

    const rawToken = PARTNER_TOKEN_RAW_PREFIX + randomToken(16);
    const apiTokenPrefix = rawToken.slice(0, 12);
    const hashedToken = await argon2.hash(rawToken);

    await PartnerProgramModel.updateOne(
      { _id: id },
      {
        $set: {
          apiTokenPrefix,
          apiToken: hashedToken,
          updatedAt: new Date(),
        },
      },
    );

    const raw = `${PARTNER_TOKEN_RAW_PREFIX}${randomToken(16)}`;
    return {
      apiTokenPrefix: raw.slice(0, 12),
      warning: `New partner token: "${raw}". Share it securely with ${program.companyName}. It must be used as Authorization: Bearer ${raw}.`,
    };
  }

  async delete(id: string) {
    const program = await PartnerProgramModel.findOne({ _id: id });
    if (!program) throw new AppError('NOT_FOUND', 'Partner program not found', 404);

    await PartnerProgramModel.deleteOne({ _id: id });
    await PartnerUsageModel.deleteMany({ partnerId: String(program._id) });
    return { deleted: true, id: String(program._id), companyName: program.companyName };
  }
}
