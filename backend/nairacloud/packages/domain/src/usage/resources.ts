import { roundMoney } from '../pricing/pricing.calculator';

export type ResourceSample = {
  cpuPct?: number | null;
  ramMb?: number | null;
  diskGb?: number | null;
};

export type PeriodResourcePeaks = {
  /** Peak effective vCPU = max(cpuPct/100 * allocatedCpu). */
  cpu: number;
  ramGb: number;
  storageGb: number;
  samples: number;
};

/**
 * Peak resources from docker-stats samples over a billing window.
 * cpuPct is already normalised to the instance's allocated vCPUs (0–100).
 */
export function peaksFromSamples(
  samples: ResourceSample[],
  allocatedCpu: number,
): PeriodResourcePeaks {
  if (samples.length === 0) {
    return { cpu: 0, ramGb: 0, storageGb: 0, samples: 0 };
  }

  const cpuAlloc = allocatedCpu > 0 ? allocatedCpu : 1;
  let peakCpuPct = 0;
  let peakRamMb = 0;
  let peakDiskGb = 0;

  for (const row of samples) {
    const cpuPct = typeof row.cpuPct === 'number' && Number.isFinite(row.cpuPct) ? row.cpuPct : 0;
    const ramMb = typeof row.ramMb === 'number' && Number.isFinite(row.ramMb) ? row.ramMb : 0;
    const diskGb = typeof row.diskGb === 'number' && Number.isFinite(row.diskGb) ? row.diskGb : 0;
    if (cpuPct > peakCpuPct) peakCpuPct = cpuPct;
    if (ramMb > peakRamMb) peakRamMb = ramMb;
    if (diskGb > peakDiskGb) peakDiskGb = diskGb;
  }

  return {
    cpu: roundMoney((peakCpuPct / 100) * cpuAlloc),
    ramGb: roundMoney(peakRamMb / 1024),
    storageGb: roundMoney(peakDiskGb),
    samples: samples.length,
  };
}

/**
 * Billable size for the period: never below the plan (reserved capacity),
 * ranks up when peak usage or an explicit allocation exceeds the plan.
 * When `peakOnly` is true (PAYG), allocated caps are ignored so idle
 * autoscale headroom does not lock in overage — only measured peaks bill.
 */
export function billableResources(input: {
  planCpu: number;
  planRamGb: number;
  planStorageGb: number;
  peak: PeriodResourcePeaks;
  allocatedCpu?: number | null;
  allocatedRamMb?: number | null;
  allocatedStorageGb?: number | null;
  peakOnly?: boolean;
}): { cpu: number; ramGb: number; storageGb: number } {
  const allocCpu =
    !input.peakOnly && typeof input.allocatedCpu === 'number' && Number.isFinite(input.allocatedCpu)
      ? input.allocatedCpu
      : 0;
  const allocRamGb =
    !input.peakOnly &&
    typeof input.allocatedRamMb === 'number' &&
    Number.isFinite(input.allocatedRamMb)
      ? input.allocatedRamMb / 1024
      : 0;
  const allocStorage =
    !input.peakOnly &&
    typeof input.allocatedStorageGb === 'number' &&
    Number.isFinite(input.allocatedStorageGb)
      ? input.allocatedStorageGb
      : 0;

  return {
    cpu: Math.max(input.planCpu, input.peak.cpu, allocCpu),
    ramGb: roundMoney(Math.max(input.planRamGb, input.peak.ramGb, allocRamGb)),
    storageGb: roundMoney(Math.max(input.planStorageGb, input.peak.storageGb, allocStorage)),
  };
}
