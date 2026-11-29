import { Injectable } from '@nestjs/common';
import { ALLOWED_IMAGES, AppError } from '@nairacloud/common';
import { NodeModel, NodeStatus, PlanModel, PlanStatus } from '@nairacloud/mongoose';
import { planAllocationMode, type AllocationMode } from './allocation-mode';

function slugify(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
}

/**
 * A plan is the contract for the hard caps an instance runs under. Docker and
 * Incus both read a missing/zero value as "no limit", so a plan row without
 * these fields would sell an uncapped instance. Validate here instead of
 * letting a gap reach provisioning.
 */
function assertBillableResources(input: { cpu: number; ramMb: number; storageGb: number }): void {
  if (!Number.isFinite(input.cpu) || input.cpu <= 0) {
    throw new AppError(
      'VALIDATION_ERROR',
      'cpu must be greater than 0 (a zero limit means unlimited)',
      400,
    );
  }
  if (!Number.isFinite(input.ramMb) || input.ramMb < 256) {
    throw new AppError('VALIDATION_ERROR', 'ramMb must be at least 256', 400);
  }
  if (!Number.isFinite(input.storageGb) || input.storageGb < 1) {
    throw new AppError('VALIDATION_ERROR', 'storageGb must be at least 1', 400);
  }
}

/** Metering fields are all "0 = off", so reject negatives and non-numbers. */
function assertPricingFields(input: {
  includedActiveUsers?: number;
  perActiveUserNgn?: number;
  includedTrafficGb?: number;
  perTrafficGbNgn?: number;
  perExtraCpuNgn?: number;
  perExtraRamGbNgn?: number;
  perExtraStorageGbNgn?: number;
}): void {
  for (const [field, value] of Object.entries(input)) {
    if (value === undefined || value === null) continue;
    if (!Number.isFinite(value) || value < 0) {
      throw new AppError(
        'VALIDATION_ERROR',
        `${field} must be a number greater than or equal to 0`,
        400,
      );
    }
  }
}

function numberOrZero(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0;
}

@Injectable()
export class PlansService {
  private async catalogExtras() {
    const regions = await NodeModel.distinct('region', {
      status: { $in: [NodeStatus.ONLINE, NodeStatus.DEGRADED, NodeStatus.DRAINING] },
      region: { $nin: [null, ''] },
    });
    const locations = (regions as string[]).filter(Boolean).sort();
    return {
      billingCycle: 'monthly' as const,
      currency: 'USD' as const,
      bandwidth: 'unmetered' as const,
      osOptions: [...ALLOWED_IMAGES],
      locations: locations.length ? locations : ['eu-central'],
    };
  }

  private enrichPlan(
    plan: Record<string, unknown>,
    extras: Awaited<ReturnType<PlansService['catalogExtras']>>,
    region?: string,
  ) {
    const base = typeof plan.priceNgn === 'number' ? plan.priceNgn : 0;
    const regionPrices = this.normalizeRegionPrices(plan.regionPrices);
    const resolved = region && regionPrices[region] !== undefined ? regionPrices[region] : base;
    return {
      ...plan,
      // Old plan documents predate metering. Normalise them so the public
      // contract always carries the full pricing shape (0 = not metered).
      includedActiveUsers: numberOrZero(plan.includedActiveUsers),
      perActiveUserNgn: numberOrZero(plan.perActiveUserNgn),
      includedTrafficGb: numberOrZero(plan.includedTrafficGb),
      perTrafficGbNgn: numberOrZero(plan.perTrafficGbNgn),
      perExtraCpuNgn: numberOrZero(plan.perExtraCpuNgn),
      perExtraRamGbNgn: numberOrZero(plan.perExtraRamGbNgn),
      perExtraStorageGbNgn: numberOrZero(plan.perExtraStorageGbNgn),
      allocationMode: planAllocationMode({
        allocationMode: plan.allocationMode as string | null | undefined,
        dedicated: Boolean(plan.dedicated),
      }),
      ...extras,
      basePriceNgn: base,
      regionPrices,
      priceNgn: resolved,
      ...(region ? { region } : {}),
    };
  }

  /** Mongoose Maps survive toJSON as objects, but accept either shape here. */
  private normalizeRegionPrices(value: unknown): Record<string, number> {
    const out: Record<string, number> = {};
    if (value instanceof Map) {
      for (const [k, v] of value) {
        if (typeof v === 'number') out[String(k)] = v;
      }
    } else if (value && typeof value === 'object') {
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
        if (typeof v === 'number') out[k] = v;
      }
    }
    return out;
  }

  async listPublic(region?: string) {
    const [plans, extras] = await Promise.all([
      PlanModel.find({ status: { $ne: PlanStatus.DISABLED } }).sort({ sortOrder: 1 }),
      this.catalogExtras(),
    ]);
    return plans.map((p) => this.enrichPlan(p.toJSON() as Record<string, unknown>, extras, region));
  }

  async adminList() {
    const plans = await PlanModel.find().sort({ sortOrder: 1 });
    return plans.map((p) => {
      const json = p.toJSON() as Record<string, unknown>;
      return {
        ...json,
        allocationMode: planAllocationMode({
          allocationMode: json.allocationMode as string | null | undefined,
          dedicated: Boolean(json.dedicated),
        }),
      };
    });
  }

  async get(id: string, region?: string) {
    const plan = await PlanModel.findById(id);
    if (!plan || plan.status === PlanStatus.DISABLED) {
      throw new AppError('NOT_FOUND', 'Plan not found', 404);
    }
    const extras = await this.catalogExtras();
    return this.enrichPlan(plan.toJSON() as Record<string, unknown>, extras, region);
  }

  async adminCreate(input: {
    name: string;
    slug?: string;
    description?: string;
    cpu: number;
    ramMb: number;
    storageGb: number;
    priceNgn: number;
    status?: PlanStatus;
    dedicated?: boolean;
    allocationMode?: AllocationMode;
    includedActiveUsers?: number;
    perActiveUserNgn?: number;
    includedTrafficGb?: number;
    perTrafficGbNgn?: number;
    perExtraCpuNgn?: number;
    perExtraRamGbNgn?: number;
    perExtraStorageGbNgn?: number;
  }) {
    const name = input.name.trim();
    if (name.length < 2) throw new AppError('VALIDATION_ERROR', 'Plan name is required', 400);
    assertBillableResources(input);
    assertPricingFields(input);
    const slug = (input.slug?.trim() || slugify(name)).toLowerCase();
    if (!/^[a-z0-9-]{2,48}$/.test(slug)) {
      throw new AppError('VALIDATION_ERROR', 'Slug must be 2-48 chars of a-z, 0-9, and -', 400);
    }
    const clash = await PlanModel.findOne({ $or: [{ name }, { slug }] });
    if (clash)
      throw new AppError('PLAN_EXISTS', 'A plan with that name or slug already exists', 409);
    const max = await PlanModel.findOne().sort({ sortOrder: -1 }).select({ sortOrder: 1 });
    const dedicated = Boolean(input.dedicated);
    const allocationMode =
      input.allocationMode ?? planAllocationMode({ dedicated, allocationMode: null });
    return PlanModel.create({
      name,
      slug,
      description: input.description?.trim() || null,
      cpu: input.cpu,
      ramMb: input.ramMb,
      storageGb: input.storageGb,
      priceNgn: input.priceNgn,
      status: input.status ?? PlanStatus.ACTIVE,
      sortOrder: (max?.sortOrder ?? 0) + 10,
      dedicated,
      allocationMode,
      includedActiveUsers: input.includedActiveUsers ?? 0,
      perActiveUserNgn: input.perActiveUserNgn ?? 0,
      includedTrafficGb: input.includedTrafficGb ?? 0,
      perTrafficGbNgn: input.perTrafficGbNgn ?? 0,
      perExtraCpuNgn: input.perExtraCpuNgn ?? 0,
      perExtraRamGbNgn: input.perExtraRamGbNgn ?? 0,
      perExtraStorageGbNgn: input.perExtraStorageGbNgn ?? 0,
    });
  }

  async adminUpdate(
    id: string,
    patch: Partial<{
      name: string;
      cpu: number;
      ramMb: number;
      storageGb: number;
      priceNgn: number;
      status: PlanStatus;
      description: string;
      dedicated: boolean;
      allocationMode: AllocationMode;
      includedActiveUsers: number;
      perActiveUserNgn: number;
      includedTrafficGb: number;
      perTrafficGbNgn: number;
      perExtraCpuNgn: number;
      perExtraRamGbNgn: number;
      perExtraStorageGbNgn: number;
    }>,
  ) {
    const plan = await PlanModel.findById(id);
    if (!plan) throw new AppError('NOT_FOUND', 'Plan not found', 404);
    assertBillableResources({
      cpu: patch.cpu ?? plan.cpu,
      ramMb: patch.ramMb ?? plan.ramMb,
      storageGb: patch.storageGb ?? plan.storageGb,
    });
    assertPricingFields(patch);
    await PlanModel.updateOne({ _id: id }, patch);
    return PlanModel.findById(id);
  }
}
