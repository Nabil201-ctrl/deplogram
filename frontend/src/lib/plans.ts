import { apiFetch } from "@/lib/api-client"
import { formatBytes } from "@/lib/format"
import { z } from "zod"

export interface Plan {
  id: string;
  name: string;
  slug: string;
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
  totalStorageGb: z.number().optional(),
  bandwidthGb: z.number(),
  priceNgn: z.number(),
}).transform((plan) => ({
  ...plan,
  totalStorageGb: plan.totalStorageGb ?? plan.buildArtifactStorageGb + plan.objectStorageGb + plan.remainingStorageGb,
}));

const plansResponseSchema = z.object({ plans: z.array(planSchema) });

/** Live plan catalog from the Deplogram API (naira prices + NGN 1,000 setup uplift). */
export async function getPlans(): Promise<Plan[] | null> {
  try {
    const body = await apiFetch<PlansResponse>("/v1/plans", {
      schema: plansResponseSchema,
      cache: "no-store",
      signal: AbortSignal.timeout(8000),
    });
    return body.plans.length ? body.plans : null;
  } catch {
    return null;
  }
}

export function planSpecLine(plan: Pick<Plan, "cpu" | "ramMb" | "buildArtifactStorageGb" | "objectStorageGb" | "remainingStorageGb" | "totalStorageGb" | "bandwidthGb">): string {
  const ram = plan.ramMb >= 1_024 ? `${plan.ramMb / 1_024} GB` : `${plan.ramMb} MB`;
  const bw = formatBytes(plan.bandwidthGb * 1000 ** 3);
  return `${plan.cpu} vCPU · ${ram} RAM · ${plan.buildArtifactStorageGb} GiB build · ${plan.objectStorageGb} GiB object · ${plan.remainingStorageGb} GiB remaining · ${plan.totalStorageGb} GiB total · ${bw} bandwidth`;
}

/** `₦3,500.00` — naira formatting for plan cards. */
export function ngn(amount: number): string {
  return `₦${amount.toLocaleString("en-NG", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}
