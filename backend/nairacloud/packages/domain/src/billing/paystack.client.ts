import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import axios, { AxiosError, AxiosInstance } from 'axios';
import { AppError, hmacSha512Hex, timingSafeEqualStr } from '@nairacloud/common';

export type PaystackInitializeResponse = {
  authorization_url: string;
  access_code: string;
  reference: string;
};

export type PaystackChargeAuthResponse = {
  status: boolean;
  message: string;
  data: {
    status: string;
    reference: string;
    amount: number;
    authorization?: { authorization_code: string };
  };
};

export type PaystackVerifyResult = {
  status: string;
  amount: number;
  currency?: string;
  channel?: string;
  paid_at?: string;
  fees?: number;
  reference: string;
  authorization?: {
    authorization_code: string;
    last4: string;
    card_type: string;
    bank: string;
    exp_month: string;
    exp_year: string;
    reusable: boolean;
  };
  customer?: { email: string };
  metadata?: Record<string, unknown>;
};

type PaystackEnvelope<T> = {
  status: boolean;
  message?: string;
  data?: T;
};

type PaystackErrorPayload = {
  message?: string;
  code?: string;
  type?: string;
};

/** Keys that come from .env.example — treat them as "not configured". */
const UNCONFIGURED_KEYS = new Set(['', 'sk_test_xxx', 'sk_live_xxx']);

@Injectable()
export class PaystackClient {
  private readonly logger = new Logger(PaystackClient.name);
  private readonly http: AxiosInstance;
  private readonly secret: string;

  constructor(config: ConfigService) {
    this.secret = (config.get<string>('PAYSTACK_SECRET_KEY') ?? '').trim();
    if (UNCONFIGURED_KEYS.has(this.secret)) {
      this.logger.error(
        'PAYSTACK_SECRET_KEY is missing or still the example placeholder. ' +
          'Checkout will return PAYMENTS_NOT_CONFIGURED until a real Paystack key is configured.',
      );
    }
    this.http = axios.create({
      baseURL: 'https://api.paystack.co',
      headers: {
        Authorization: `Bearer ${this.secret}`,
        'Content-Type': 'application/json',
      },
      timeout: 20_000,
    });
  }

  verifySignature(rawBody: Buffer | string, signature: string | undefined): boolean {
    if (!signature) return false;
    const secret = process.env.PAYSTACK_WEBHOOK_SECRET || this.secret;
    const computed = hmacSha512Hex(secret, rawBody);
    return timingSafeEqualStr(computed, signature);
  }

  async initialize(params: {
    email: string;
    amountKobo: number;
    reference: string;
    callbackUrl?: string;
    metadata?: Record<string, unknown>;
    channels?: Array<'card' | 'bank' | 'ussd' | 'bank_transfer' | 'qr' | 'mobile_money'>;
  }): Promise<PaystackInitializeResponse> {
    const email = params.email?.trim();
    if (!email) {
      throw new AppError('EMAIL_REQUIRED', 'An email address is required to start a payment', 400);
    }
    if (!Number.isInteger(params.amountKobo) || params.amountKobo <= 0) {
      throw new AppError(
        'INVALID_AMOUNT',
        'Payment amount must be a positive whole number of kobo',
        400,
      );
    }

    const response = await this.call<PaystackEnvelope<PaystackInitializeResponse>>(
      'initialize',
      () =>
        this.http.post('/transaction/initialize', {
          email,
          amount: params.amountKobo,
          reference: params.reference,
          currency: 'NGN',
          ...(params.callbackUrl ? { callback_url: params.callbackUrl } : {}),
          ...(params.metadata ? { metadata: params.metadata } : {}),
          channels: params.channels ?? ['card', 'bank', 'ussd', 'bank_transfer'],
        }),
    );

    if (!response.status || !response.data?.authorization_url) {
      throw new AppError(
        'PAYMENT_REJECTED',
        response.message ?? 'Paystack could not start this payment',
        400,
      );
    }
    return response.data;
  }

  async verify(reference: string): Promise<PaystackVerifyResult> {
    const response = await this.call<PaystackEnvelope<PaystackVerifyResult>>('verify', () =>
      this.http.get(`/transaction/verify/${encodeURIComponent(reference)}`),
    );
    if (!response.status || !response.data) {
      throw new AppError(
        'PAYMENT_NOT_FOUND',
        response.message ?? 'Payment reference not found',
        404,
      );
    }
    return response.data;
  }

  async chargeAuthorization(params: {
    email: string;
    amountKobo: number;
    authorizationCode: string;
    reference: string;
  }): Promise<PaystackChargeAuthResponse> {
    const response = await this.call<PaystackEnvelope<PaystackChargeAuthResponse['data']>>(
      'charge_authorization',
      () =>
        this.http.post('/transaction/charge_authorization', {
          email: params.email,
          amount: params.amountKobo,
          authorization_code: params.authorizationCode,
          reference: params.reference,
          currency: 'NGN',
        }),
    );
    if (!response.status || !response.data) {
      throw new AppError(
        'CHARGE_FAILED',
        response.message ?? 'The saved card could not be charged',
        402,
      );
    }
    return {
      status: response.status,
      message: response.message ?? '',
      data: response.data,
    };
  }

  private ensureConfigured(): void {
    if (UNCONFIGURED_KEYS.has(this.secret)) {
      throw new AppError(
        'PAYMENTS_NOT_CONFIGURED',
        'Card payments are not available right now. Please contact support.',
        503,
      );
    }
  }

  private async call<T>(operation: string, request: () => Promise<{ data: T }>): Promise<T> {
    this.ensureConfigured();
    try {
      const { data } = await request();
      return data;
    } catch (error) {
      throw this.toAppError(error, operation);
    }
  }

  /**
   * Translate provider/transport failures into API errors with a stable code.
   * Never leak the secret key; log only status and Paystack's message.
   */
  private toAppError(error: unknown, operation: string): AppError {
    if (error instanceof AppError) return error;

    if (axios.isAxiosError(error)) {
      const axiosError = error as AxiosError<PaystackErrorPayload>;
      const status = axiosError.response?.status;
      const providerMessage = axiosError.response?.data?.message;
      const providerCode = axiosError.response?.data?.code;

      if (!axiosError.response) {
        this.logger.error(`Paystack ${operation} request failed: ${axiosError.message}`);
        return new AppError(
          'PAYMENT_PROVIDER_UNAVAILABLE',
          'Could not reach the payment provider. Please try again.',
          502,
        );
      }

      this.logger.error(
        `Paystack ${operation} failed status=${status} code=${providerCode ?? 'unknown'} ` +
          `message=${providerMessage ?? 'unknown'}`,
      );

      if (status === 401 || status === 403) {
        // The key is invalid/revoked/for the wrong environment. This is an
        // operator problem, not something the payer can fix.
        return new AppError(
          'PAYMENT_PROVIDER_AUTH',
          'The payment provider rejected our credentials. Please contact support.',
          502,
        );
      }
      if (status === 429) {
        return new AppError(
          'PAYMENT_PROVIDER_BUSY',
          'The payment provider is busy. Please try again in a moment.',
          503,
        );
      }
      if (status !== undefined && status >= 400 && status < 500) {
        return new AppError(
          'PAYMENT_REJECTED',
          providerMessage ?? 'The payment could not be started. Please check your details.',
          400,
        );
      }
      return new AppError(
        'PAYMENT_PROVIDER_UNAVAILABLE',
        'The payment provider is temporarily unavailable. Please try again.',
        502,
      );
    }

    this.logger.error(
      `Paystack ${operation} failed: ${error instanceof Error ? error.message : String(error)}`,
    );
    return new AppError(
      'PAYMENT_PROVIDER_UNAVAILABLE',
      'The payment provider is temporarily unavailable. Please try again.',
      502,
    );
  }
}
