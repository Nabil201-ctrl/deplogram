import { Injectable } from '@nestjs/common';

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

const nairaCloudPrice = (slug: string): number => {
  switch (slug) {
    case 'free':
      return 0;
    case 'starter':
      return 4_000;
    case 'basic':
      return 6_000;
    case 'standard':
      return 13_000;
    case 'pro':
      return 19_000;
    default:
      return 0;
  }
};

/** Only paid plans carry the setup uplift; Free stays free. */
const planPrice = (slug: string): number => {
  const base = nairaCloudPrice(slug);
  return slug === 'free' ? base : base + SETUP_UPLIFT_NGN;
};

export interface PublicPlan {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  cpu: number;
  ramMb: number;
  /** Build artifact storage in GB (compiled deploy output) */
  buildArtifactStorageGb: number;
  /** Object storage in GB (user uploads, storage page files) */
  objectStorageGb: number;
  /** Remaining shared storage in GB (can be used for either build artifact or object storage) */
  remainingStorageGb: number;
  /** Total storage in GB (build artifact + object storage + remaining) */
  totalStorageGb: number;
  /** Bandwidth in GB */
  bandwidthGb: number;
  priceNgn: number;
}

const PLANS: PublicPlan[] = [
  {
    id: 'plan-free',
    name: 'Free',
    slug: 'free',
    description: 'All your services on one shared cluster, capped at 0.5 vCPU · 512 MB RAM · 2 GB build artifact storage · 3 GB object storage · 5 GB total storage · 500 MB bandwidth.',
    cpu: 0.5,
    ramMb: 512,
    buildArtifactStorageGb: 2,
    objectStorageGb: 3,
    remainingStorageGb: 0,
    totalStorageGb: 5,
    bandwidthGb: 0.5,
    priceNgn: planPrice('free'),
  },
  {
    id: 'plan-starter',
    name: 'Starter',
    slug: 'starter',
    description: 'One shared cluster for all your services, with 1 vCPU · 1 GB RAM · 3 GB build artifact storage · 5 GB object storage · 10 GB remaining storage · 18 GB total storage · 5 GB bandwidth.',
    cpu: 1,
    ramMb: 1_024,
    buildArtifactStorageGb: 3,
    objectStorageGb: 5,
    remainingStorageGb: 10,
    totalStorageGb: 18,
    bandwidthGb: 5,
    priceNgn: planPrice('starter'),
  },
  {
    id: 'plan-basic',
    name: 'Basic',
    slug: 'basic',
    description: 'One shared cluster for all your services, with 2 vCPU · 2 GB RAM · 5 GB build artifact storage · 10 GB object storage · 20 GB remaining storage · 35 GB total storage · 50 GB bandwidth.',
    cpu: 2,
    ramMb: 2_048,
    buildArtifactStorageGb: 5,
    objectStorageGb: 10,
    remainingStorageGb: 20,
    totalStorageGb: 35,
    bandwidthGb: 50,
    priceNgn: planPrice('basic'),
  },
  {
    id: 'plan-standard',
    name: 'Standard',
    slug: 'standard',
    description: 'One shared cluster for all your services, with 4 vCPU · 4 GB RAM · 20 GB build artifact storage · 40 GB object storage · 20 GB remaining storage · 80 GB total storage · 500 GB bandwidth.',
    cpu: 4,
    ramMb: 4_096,
    buildArtifactStorageGb: 20,
    objectStorageGb: 40,
    remainingStorageGb: 20,
    totalStorageGb: 80,
    bandwidthGb: 500,
    priceNgn: planPrice('standard'),
  },
  {
    id: 'plan-pro',
    name: 'Pro',
    slug: 'pro',
    description: 'One shared cluster for all your services, with 4 vCPU · 8 GB RAM · 25 GB build artifact storage · 50 GB object storage · 25 GB remaining storage · 100 GB total storage · 500 GB bandwidth.',
    cpu: 4,
    ramMb: 8_192,
    buildArtifactStorageGb: 25,
    objectStorageGb: 50,
    remainingStorageGb: 25,
    totalStorageGb: 100,
    bandwidthGb: 500,
    priceNgn: planPrice('pro'),
  },
];

/** Deplogram plans are always 1,000 NGN above NairaCloud's base price. */
export const DEPLOGRAM_SETUP_UPLIFT_NGN = SETUP_UPLIFT_NGN;

@Injectable()
export class PlansService {
  listPublic(): PublicPlan[] {
    return [...PLANS];
  }
}
