import type { ConfigService } from '@nestjs/config';

/** Platform PAYG rates from .env (NGN). */
export type PaygRates = {
  perExtraCpuNgn: number;
  perExtraRamGbNgn: number;
  perTrafficGbNgn: number;
  includedTrafficGb: number;
  autoscaleCpuThreshold: number;
  autoscaleRamThreshold: number;
  autoscaleCpuMax: number;
  autoscaleRamMbMax: number;
  autoscaleCpuStep: number;
  autoscaleRamMbStep: number;
};

function num(config: ConfigService, key: string, fallback: number): number {
  const raw = config.get<string | number>(key);
  const n = typeof raw === 'number' ? raw : Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

export function paygRatesFromEnv(config: ConfigService): PaygRates {
  return {
    perExtraCpuNgn: num(config, 'USAGE_RATE_CPU_NGN', 700),
    perExtraRamGbNgn: num(config, 'USAGE_RATE_RAM_GB_NGN', 700),
    perTrafficGbNgn: num(config, 'USAGE_RATE_EGRESS_GB_NGN', 400),
    includedTrafficGb: num(config, 'USAGE_INCLUDED_EGRESS_GB', 2),
    autoscaleCpuThreshold: num(config, 'USAGE_AUTOSCALE_CPU_THRESHOLD', 80),
    autoscaleRamThreshold: num(config, 'USAGE_AUTOSCALE_RAM_THRESHOLD', 85),
    autoscaleCpuMax: num(config, 'USAGE_AUTOSCALE_CPU_MAX', 8),
    autoscaleRamMbMax: num(config, 'USAGE_AUTOSCALE_RAM_MB_MAX', 16384),
    autoscaleCpuStep: num(config, 'USAGE_AUTOSCALE_CPU_STEP', 1),
    autoscaleRamMbStep: num(config, 'USAGE_AUTOSCALE_RAM_MB_STEP', 1024),
  };
}
