import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { REQUIRE_PAYMENT_KEY } from '@nairacloud/common';
import { AppError } from '@nairacloud/common';
import { InstanceModel, PaymentModel, PaymentStatus, PlanModel } from '@nairacloud/mongoose';

@Injectable()
export class PaymentGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const requirePayment = this.reflector.getAllAndOverride<boolean>(REQUIRE_PAYMENT_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!requirePayment) {
      return true;
    }

    const req = context.switchToHttp().getRequest();
    const instanceId = req.params?.id ?? req.body?.instanceId ?? req.query?.instanceId;
    if (!instanceId) {
      return true;
    }

    const instance = (await InstanceModel.findOne({ _id: instanceId }).lean()) as any;
    if (!instance) {
      return true;
    }

    // Free plans and partner builds do not require per-instance payment.
    if (instance.partnerBuild) {
      return true;
    }

    const plan = (await PlanModel.findOne({ _id: instance.planId }).lean()) as any;
    if (!plan || Number(plan.priceNgn) <= 0) {
      return true;
    }

    const paid = await PaymentModel.findOne({
      instanceId,
      status: PaymentStatus.SUCCESS,
    }).lean();

    if (!paid) {
      throw new AppError('PAYMENT_REQUIRED', 'Payment has not succeeded for this instance', 402);
    }

    return true;
  }
}
