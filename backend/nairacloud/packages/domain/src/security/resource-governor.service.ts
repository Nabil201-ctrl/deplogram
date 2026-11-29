import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AppError } from '@nairacloud/common';
import { InstanceModel, InstanceStatus } from '@nairacloud/mongoose';

/** Minimal plan/resource shape the governor validates against. */
export interface PlanResourceSpec {
  cpu: number;
  ramMb: number;
  storageGb: number;
  capSet: string;
  portMappings?: Array<{ hostPort: number; containerPort: number }>;
}

/**
 * ResourceGovernor — layer 11 (resource abuse protection).
 *
 * Enforces hard per-tenant / per-instance limits so no single customer can
 * become a denial-of-service against the rest of the platform. Limits are
 * configurable via env and are enforced on the control plane (in addition to
 * runtime caps enforced by the node agent).
 *
 * Caps:
 *  - instances per organization      (NAIRACLOUD_INSTANCE_LIMIT_PER_ORG, default 20)
 *  - ports per instance              (NAIRACLOUD_MAX_PORTS_PER_INSTANCE, default 10)
 *  - cpu / ram / storage ceilings    (NAIRACLOUD_MAX_* per plan)
 */
@Injectable()
export class ResourceGovernorService {
  constructor(private readonly config: ConfigService) {}

  /** Max instances a single org may hold (non-deleted). 0 = unlimited. */
  private get instanceLimitPerOrg(): number {
    return Number(this.config.get<string | number>('NAIRACLOUD_INSTANCE_LIMIT_PER_ORG')) || 20;
  }

  /** Max published ports allowed on a single instance. */
  private get maxPortsPerInstance(): number {
    return Number(this.config.get<string | number>('NAIRACLOUD_MAX_PORTS_PER_INSTANCE')) || 10;
  }

  async assertOrganizationQuota(userId: string, orgId: string): Promise<void> {
    if (this.instanceLimitPerOrg <= 0) return;
    const count = await InstanceModel.countDocuments({
      $or: [{ userId }, { organizationId: orgId }],
      deletedAt: null,
      status: { $ne: InstanceStatus.DELETED },
    });
    if (count >= this.instanceLimitPerOrg) {
      throw new AppError(
        'ORG_LIMIT_EXCEEDED',
        `Organization has reached its instance limit of ${this.instanceLimitPerOrg}`,
        429,
      );
    }
  }

  assertPlanPortCap(plan: PlanResourceSpec): void {
    const n = plan.portMappings?.length ?? 0;
    if (n > this.maxPortsPerInstance) {
      throw new AppError(
        'PORT_LIMIT_EXCEEDED',
        `Plan exposes ${n} ports; the platform cap is ${this.maxPortsPerInstance} per instance`,
        400,
      );
    }
  }

  /** Deny-list + range check before hot-publishing a customer service port. */
  assertPublishableContainerPort(containerPort: number): void {
    if (!Number.isInteger(containerPort) || containerPort < 1 || containerPort > 65535) {
      throw new AppError('PORT_INVALID', `Container port ${containerPort} is out of range`, 400);
    }
    if (containerPort === 22) {
      throw new AppError(
        'PORT_DENIED',
        'SSH is published by the platform; choose another container port',
        400,
      );
    }
    const denied: Record<number, string> = {
      25: 'SMTP',
      137: 'NetBIOS',
      138: 'NetBIOS',
      139: 'NetBIOS',
      445: 'SMB',
      1900: 'SSDP',
      5353: 'mDNS',
    };
    if (denied[containerPort]) {
      throw new AppError(
        'PORT_DENIED',
        `Publishing container port ${containerPort} (${denied[containerPort]}) is not allowed`,
        400,
      );
    }
  }

  /** Cap check for an instance that already has some published ports (SSH counts). */
  assertInstanceCanPublishMore(currentPortCount: number): void {
    if (currentPortCount >= this.maxPortsPerInstance) {
      throw new AppError(
        'PORT_LIMIT_EXCEEDED',
        `Instance already has ${currentPortCount} published ports; the platform cap is ${this.maxPortsPerInstance}`,
        400,
      );
    }
  }

  assertResourceCeilings(plan: PlanResourceSpec): void {
    const maxCpu = Number(this.config.get<string | number>('NAIRACLOUD_MAX_CPU')) || Infinity;
    const maxRam = Number(this.config.get<string | number>('NAIRACLOUD_MAX_RAM_MB')) || Infinity;
    const maxDisk =
      Number(this.config.get<string | number>('NAIRACLOUD_MAX_STORAGE_GB')) || Infinity;
    if (plan.cpu > maxCpu)
      throw new AppError('PLAN_CPU_EXCEEDS_PLATFORM', 'Plan CPU exceeds platform ceiling', 400);
    if (plan.ramMb > maxRam)
      throw new AppError('PLAN_RAM_EXCEEDS_PLATFORM', 'Plan RAM exceeds platform ceiling', 400);
    if (plan.storageGb > maxDisk)
      throw new AppError(
        'PLAN_STORAGE_EXCEEDS_PLATFORM',
        'Plan storage exceeds platform ceiling',
        400,
      );
    if (plan.capSet === 'full') {
      const allowed = this.config.get<string>('NAIRACLOUD_ALLOW_PRIVILEGED') === 'true';
      if (!allowed)
        throw new AppError(
          'PRIVILEGED_DENIED',
          'Privileged instances are disabled on this cluster',
          400,
        );
    }
  }

  /**
   * Validate the resource ask against the plan and platform ceilings before
   * scheduling. Centralizes the "validate resources" step of the provision
   * flow.
   */
  async validateProvision(userId: string, orgId: string, plan: PlanResourceSpec): Promise<void> {
    await this.assertOrganizationQuota(userId, orgId);
    this.assertPlanPortCap(plan);
    this.assertResourceCeilings(plan);
  }
}
