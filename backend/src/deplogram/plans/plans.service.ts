import { Injectable } from '@nestjs/common';
import { PLANS, type Plan } from '../types.js';

/**
 * Deplogram plan catalog.
 *
 * Prices are anchored to NairaCloud's published monthly naira prices, plus a
 * one-time setup uplift of NGN 1,000 on every plan while Deplogram is being
 * set up. Naira is the anchor: the uplift is applied on top of NairaCloud's
 * base price for each tier, so every Deplogram plan costs NGN 1,000 more than
 * its NairaCloud equivalent.
 */
const SETUP_UPLIFT_NGN = 1_000;

const nairaCloudPrices: Record<Plan, number> = {
  free: 0,
  starter: 4_000,
  basic: 6_000,
  standard: 13_000,
  pro: 19_000,
};

/** Only paid plans carry the setup uplift; Free stays free. */
const planPrice = (slug: Plan): number => {
  const base = nairaCloudPrices[slug];
  return slug === 'free' ? base : base + SETUP_UPLIFT_NGN;
};

export interface PublicPlan {
  id: string;
  name: string;
  slug: Plan;
  description: string | null;
  cpu: number;
  ramMb: number;
  /** Build artifact storage in GiB (compiled deploy output) */
  buildArtifactStorageGb: number;
  /** Object storage in GiB (user uploads, storage page files) */
  objectStorageGb: number;
  /** Disk capacity in GiB outside the build artifact and object storage allowances. */
  remainingStorageGb: number;
  /** Total storage in GiB (build artifact + object storage + remaining) */
  totalStorageGb: number;
  /** Bandwidth in GB */
  bandwidthGb: number;
  priceNgn: number;
}

const catalog: Record<Plan, PublicPlan> = {
  free: {
    id: 'plan-free',
    name: 'Free',
    slug: 'free',
    description: 'All your services on one shared cluster, capped at 0.5 vCPU · 512 MB RAM · 2 GiB build artifact storage · 3 GiB object storage · 5 GiB total storage · 500 MB bandwidth.',
    cpu: 0.5,
    ramMb: 512,
    buildArtifactStorageGb: 2,
    objectStorageGb: 3,
    remainingStorageGb: 0,
    totalStorageGb: 5,
    bandwidthGb: 0.5,
    priceNgn: planPrice('free'),
  },
  starter: {
    id: 'plan-starter',
    name: 'Starter',
    slug: 'starter',
    description: 'One shared cluster for all your services, with 1 vCPU · 1 GB RAM · 5 GiB build artifact storage · 10 GiB object storage · 5 GiB remaining storage · 20 GiB total storage · 5 GB bandwidth.',
    cpu: 1,
    ramMb: 1_024,
    buildArtifactStorageGb: 5,
    objectStorageGb: 10,
    remainingStorageGb: 5,
    totalStorageGb: 20,
    bandwidthGb: 5,
    priceNgn: planPrice('starter'),
  },
  basic: {
    id: 'plan-basic',
    name: 'Basic',
    slug: 'basic',
    description: 'One shared cluster for all your services, with 2 vCPU · 2 GB RAM · 10 GiB build artifact storage · 20 GiB object storage · 10 GiB remaining storage · 40 GiB total storage · 50 GB bandwidth.',
    cpu: 2,
    ramMb: 2_048,
    buildArtifactStorageGb: 10,
    objectStorageGb: 20,
    remainingStorageGb: 10,
    totalStorageGb: 40,
    bandwidthGb: 50,
    priceNgn: planPrice('basic'),
  },
  standard: {
    id: 'plan-standard',
    name: 'Standard',
    slug: 'standard',
    description: 'One shared cluster for all your services, with 4 vCPU · 4 GB RAM · 20 GiB build artifact storage · 40 GiB object storage · 20 GiB remaining storage · 80 GiB total storage · 500 GB bandwidth.',
    cpu: 4,
    ramMb: 4_096,
    buildArtifactStorageGb: 20,
    objectStorageGb: 40,
    remainingStorageGb: 20,
    totalStorageGb: 80,
    bandwidthGb: 500,
    priceNgn: planPrice('standard'),
  },
  pro: {
    id: 'plan-pro',
    name: 'Pro',
    slug: 'pro',
    description: 'One shared cluster for all your services, with 4 vCPU · 8 GB RAM · 25 GiB build artifact storage · 50 GiB object storage · 25 GiB remaining storage · 100 GiB total storage · 500 GB bandwidth.',
    cpu: 4,
    ramMb: 8_192,
    buildArtifactStorageGb: 25,
    objectStorageGb: 50,
    remainingStorageGb: 25,
    totalStorageGb: 100,
    bandwidthGb: 500,
    priceNgn: planPrice('pro'),
  },
};

/** Deplogram plans are always 1,000 NGN above NairaCloud's base price. */
export const DEPLOGRAM_SETUP_UPLIFT_NGN = SETUP_UPLIFT_NGN;

export function objectStorageLimitBytes(slug: string): number {
  const plan = Object.hasOwn(catalog, slug) ? catalog[slug as Plan] : catalog.free;
  return plan.objectStorageGb * 1024 ** 3;
}

@Injectable()
export class PlansService {
  listPublic(): PublicPlan[] {
    return PLANS.map((slug) => ({ ...catalog[slug] }));
  }

  getPublic(slug: Plan): PublicPlan | undefined {
    return Object.hasOwn(catalog, slug) ? { ...catalog[slug] } : undefined;
  }
}
