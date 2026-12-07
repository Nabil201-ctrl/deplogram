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
  storageGb: number;
  priceNgn: number;
}

const PLANS: PublicPlan[] = [
  {
    id: 'plan-free',
    name: 'Free',
    slug: 'free',
    description: 'All your services on one shared cluster, capped at 0.5 vCPU · 512 MB RAM · 2 GB build artifact storage. Upgrade when you max out.',
    cpu: 0.5,
    ramMb: 512,
    storageGb: 2,
    priceNgn: planPrice('free'),
  },
  {
    id: 'plan-starter',
    name: 'Starter',
    slug: 'starter',
    description: 'One shared cluster for all your services, with 1 vCPU · 1 GB RAM · 5 GB build artifact storage headroom before you max out.',
    cpu: 1,
    ramMb: 1_024,
    storageGb: 5,
    priceNgn: planPrice('starter'),
  },
  {
    id: 'plan-basic',
    name: 'Basic',
    slug: 'basic',
    description: 'One shared cluster for all your services, with 2 vCPU · 2 GB RAM · 8 GB storage headroom before you max out.',
    cpu: 2,
    ramMb: 2_048,
    storageGb: 8,
    priceNgn: planPrice('basic'),
  },
  {
    id: 'plan-standard',
    name: 'Standard',
    slug: 'standard',
    description: 'One shared cluster for all your services, with 4 vCPU · 4 GB RAM · 11 GB storage headroom before you max out.',
    cpu: 4,
    ramMb: 4_096,
    storageGb: 11,
    priceNgn: planPrice('standard'),
  },
  {
    id: 'plan-pro',
    name: 'Pro',
    slug: 'pro',
    description: 'One shared cluster for all your services, with 4 vCPU · 8 GB RAM · 14 GB storage headroom before you max out.',
    cpu: 4,
    ramMb: 8_192,
    storageGb: 14,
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
