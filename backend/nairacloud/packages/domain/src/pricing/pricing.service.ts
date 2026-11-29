import { Injectable } from '@nestjs/common';
import { AppError } from '@nairacloud/common';
import { PlanModel, PlanStatus } from '@nairacloud/mongoose';
import { quotePlan, recommendPlan } from './pricing.calculator';
import type { PricingQuoteResult, PricingRequest, RecommendedQuote } from './pricing.types';

@Injectable()
export class PricingService {
  /**
   * Quote a workload. Without a `planId` the cheapest plan that can provision
   * the request is recommended; with one, the quote is pinned to that plan so
   * the customer can see the overage before choosing it.
   */
  async quote(input: PricingRequest & { planId?: string }): Promise<PricingQuoteResult> {
    const plans = await PlanModel.find({
      status: { $ne: PlanStatus.DISABLED },
    }).sort({ sortOrder: 1 });

    if (plans.length === 0) {
      throw new AppError('NO_PLANS', 'No plans are available for pricing', 503);
    }

    const planRows = plans.map((plan) => plan.toJSON() as Parameters<typeof quotePlan>[0]);

    if (input.planId) {
      const plan = planRows.find((row) => row.id === input.planId || row.slug === input.planId);
      if (!plan) throw new AppError('NOT_FOUND', 'Plan not found', 404);

      const quote = quotePlan(plan, input);
      const pinned: RecommendedQuote = {
        ...quote,
        recommended: false,
        alternatives: [],
      };
      return {
        requested: quote.requested,
        quote: pinned,
        consideredPlanIds: [quote.plan.id],
      };
    }

    return recommendPlan(planRows, input);
  }
}
