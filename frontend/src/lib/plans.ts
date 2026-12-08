import { apiFetch } from "@/lib/api-client"
import { z } from "zod"

/**
 * Deplogram plan catalog.
 *
 * Prices are anchored to NairaCloud's published monthly naira prices plus a
 * one-time setup uplift of NGN 1,000 on every plan while Deplogram is being
 * set up. Naira is the anchor: the uplift is applied on top of NairaCloud's
 * base price for each tier, so every Deplogram plan costs NGN 1,000 more than
 * its NairaCloud equivalent.
 *
 * This static catalog mirrors `GET /v1/plans` on the backend, which is the
 * single source of truth. Keep the two in step.
 */
export const SETUP_UPLIFT_NGN = 1_000;

const nairaCloudPrice = (slug: string): number => {
  switch (slug) {
    case "free":
      return 0;
    case "starter":
      return 4_000;
    case "basic":
      return 6_000;
    default:
      return 0;
  }
};

/** Only paid plans carry the setup uplift; Free stays free. */
export const PLAN_CATALOG = {
  free: { name: "FREE", priceNgn: 0, cpu: 0.5, ramMb: 512, buildArtifactStorageGb: 2, objectStorageGb: 3, remainingStorageGb: 5, totalStorageGb: 10, bandwidthGb: 0.5 },
  starter: { name: "STARTER", priceNgn: nairaCloudPrice("starter") + SETUP_UPLIFT_NGN, cpu: 1, ramMb: 1_024, buildArtifactStorageGb: 3, objectStorageGb: 5, remainingStorageGb: 10, totalStorageGb: 18, bandwidthGb: 5 },
  basic: { name: "BASIC", priceNgn: nairaCloudPrice("basic") + SETUP_UPLIFT_NGN, cpu: 2, ramMb: 2_048, buildArtifactStorageGb: 5, objectStorageGb: 10, remainingStorageGb: 20, totalStorageGb: 35, bandwidthGb: 50 },
} as const;

export type PlanKey = keyof typeof PLAN_CATALOG;

export interface Plan {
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

export interface PlansResponse {
  plans: Plan[];
}

const planSchema = z.object({
  id: z.string(),
  name: z.string(),
  slug: z.string(),
  description: z.string().nullable(),
  cpu: z.number(),
  ramMb: z.number(),
  buildArtifactStorageGb: z.number(),
  objectStorageGb: z.number(),
  remainingStorageGb: z.number(),
  totalStorageGb: z.number(),
  bandwidthGb: z.number(),
  priceNgn: z.number(),
});

const plansResponseSchema = z.object({ plans: z.array(planSchema) });

/** Live plan catalog from the Deplogram API (naira prices + NGN 1,000 setup uplift). */
export async function getPlans(): Promise<Plan[] | null> {
  try {
    const body = await apiFetch<PlansResponse>("/v1/plans", { schema: plansResponseSchema });
    return body.plans;
  } catch {
    return null;
  }
}

export function planSpecLine(plan: Pick<Plan, "cpu" | "ramMb" | "buildArtifactStorageGb" | "objectStorageGb" | "remainingStorageGb" | "totalStorageGb" | "bandwidthGb">): string {
  const ram = plan.ramMb >= 1_024 ? `${plan.ramMb / 1_024} GB` : `${plan.ramMb} MB`;
  const bw = plan.bandwidthGb >= 1_024 ? `${plan.bandwidthGb / 1_024} TB` : `${plan.bandwidthGb} GB`;
  return `${plan.cpu} vCPU · ${ram} RAM · ${plan.buildArtifactStorageGb} GB build · ${plan.objectStorageGb} GB object · ${plan.remainingStorageGb} GB remaining · ${plan.totalStorageGb} GB total · ${bw} bandwidth`;
}

/** `₦3,500.00` — naira formatting for plan cards. */
export function ngn(amount: number): string {
  return `₦${amount.toLocaleString("en-NG", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}
