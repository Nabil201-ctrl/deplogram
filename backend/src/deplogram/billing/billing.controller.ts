import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  Param,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import { ApiTags, ApiOperation } from '@nestjs/swagger';
import { IsOptional, IsString } from 'class-validator';
import type { Request } from 'express';
import { BillingService } from './billing.service.js';

class CheckoutDto {
  @IsString() planSlug!: string;
}

class VerifyCheckoutDto {
  @IsString() reference!: string;
}

class UpdateSubDto {
  @IsOptional()
  @IsString()
  action?: 'cancel' | 'upgrade' | 'downgrade';
  @IsOptional()
  @IsString()
  planId?: string;
}

@ApiTags('Billing')
@Controller('v1/billing')
export class BillingController {
  constructor(private readonly billing: BillingService) {}

  @Post('checkout')
  @ApiOperation({ summary: 'Create a Paystack checkout session for a plan' })
  checkout(@Req() req: Request, @Body() dto: CheckoutDto) {
    const userId = (req as any).user?.id;
    if (!userId) throw new Error('Unauthorized');
    return this.billing.checkout(userId, dto.planSlug);
  }

  @Post('checkout/verify')
  @ApiOperation({ summary: 'Verify a Paystack checkout reference' })
  async verifyCheckout(@Body() dto: VerifyCheckoutDto) {
    if (!dto.reference) {
      throw new Error('reference is required');
    }
    return this.billing.retryVerification(dto.reference);
  }

  @Get('checkout/status/:reference')
  @ApiOperation({ summary: 'Check payment status for a checkout reference' })
  checkPaymentStatus(@Param('reference') reference: string) {
    return this.billing.checkPaymentStatus(reference);
  }

  @Post('webhooks/paystack')
  @ApiOperation({ summary: 'Paystack webhook' })
  webhooks(
    @Req() req: Request & { rawBody?: Buffer },
    @Headers('x-paystack-signature') signature?: string,
  ) {
    const raw = req.rawBody ?? Buffer.from(JSON.stringify(req.body ?? {}));
    return this.billing.enqueueWebhook(raw, signature);
  }

  @Get('payments')
  listPayments(@Req() req: Request, @Query() q: any) {
    const userId = (req as any).user?.id;
    return this.billing.listPayments(userId, q.page ?? 1, q.limit ?? 20);
  }

  @Get('invoices')
  listInvoices(@Req() req: Request, @Query() q: any) {
    const userId = (req as any).user?.id;
    return this.billing.listInvoices(userId, q.page ?? 1, q.limit ?? 20);
  }

  @Get('invoices/:id')
  @ApiOperation({ summary: 'Invoice details (ownership-scoped)' })
  getInvoice(@Req() req: Request, @Param('id') id: string) {
    const userId = (req as any).user?.id;
    return this.billing.getInvoice(userId, id);
  }

  @Get('payment-methods')
  methods(@Req() req: Request) {
    const userId = (req as any).user?.id;
    return this.billing.listPaymentMethods(userId);
  }

  @Post('payment-methods')
  addMethod() {
    return this.billing.addPaymentMethodPlaceholder();
  }

  @Delete('payment-methods/:id')
  delMethod(@Req() req: Request, @Param('id') id: string) {
    const userId = (req as any).user?.id;
    return this.billing.deletePaymentMethod(userId, id);
  }
}
