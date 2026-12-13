import { createHash, createHmac, randomBytes } from 'node:crypto';

const PAYSTACK_BASE = 'https://api.paystack.co';

export interface PaystackInitializeResponse {
  status: boolean;
  message: string;
  data: {
    authorization_url: string;
    access_code: string;
    reference: string;
  };
}

export interface PaystackVerifyResponse {
  status: boolean;
  message: string;
  data: {
    id: number;
    reference: string;
    amount: number; // kobo
    currency: string;
    transaction_date: string;
    status: string; // 'success' | 'failed' | 'abandoned'
    gateway_response: string;
    paid_at: string | null;
    channel: string;
    authorization: {
      authorization_code: string;
      last4: string | null;
      exp_month: string | null;
      exp_year: string | null;
      card_type: string | null;
      bank: string | null;
      country_code: string | null;
      reusable: boolean;
      signature: string | null;
      account_name: string | null;
    } | null;
    customer: {
      id: number;
      email: string;
    } | null;
    metadata: Record<string, any> | null;
  };
}

export interface PaystackBank {
  name: string;
  slug: string;
  code: string;
  longcode: string | null;
  gateway: string | null;
  pay_with_bank: boolean | null;
  active: boolean;
  country: string;
  currency: string;
  type: string | null;
  is_deleted: boolean;
  createdAt: string;
  updatedAt: string;
}

export class PaystackClient {
  private readonly secretKey: string;
  private readonly publicKey: string;
  private readonly timeoutMs: number;

  constructor(secretKey: string, publicKey: string, timeoutMs = 30_000) {
    this.secretKey = secretKey;
    this.publicKey = publicKey;
    this.timeoutMs = timeoutMs;
  }

  private async request<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
    const url = `${PAYSTACK_BASE}${path}`;
    const bodyStr = body ? JSON.stringify(body) : '';
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.secretKey}`,
      'Content-Type': 'application/json',
    };
    let response: Response;
    try {
      response = await fetch(url, {
        method,
        headers,
        ...(body ? { body: bodyStr } : {}),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch {
      throw new Error('Unable to reach Paystack. Check your connection.');
    }
    const text = await response.text();
    if (!response.ok) {
      throw new Error(`Paystack API error (${response.status}): ${text}`);
    }
    return JSON.parse(text) as T;
  }

  /**
   * Initialize a Paystack checkout transaction. Returns the authorization URL
   * the frontend must redirect the customer to.
   */
  async initialize(input: {
    email: string;
    amountKobo: number;
    reference: string;
    callbackUrl?: string;
    metadata?: Record<string, any>;
  }): Promise<PaystackInitializeResponse> {
    return this.request<PaystackInitializeResponse>('POST', '/transaction/initialize', {
      email: input.email,
      amount: input.amountKobo,
      reference: input.reference,
      callback_url: input.callbackUrl,
      metadata: input.metadata,
    });
  }

  /**
   * Verify a Paystack transaction reference. Returns the transaction data.
   */
  async verify(reference: string): Promise<PaystackVerifyResponse> {
    return this.request<PaystackVerifyResponse>('GET', `/transaction/verify/${encodeURIComponent(reference)}`);
  }

  /**
   * Charge an existing authorization code (recurring/renewal billing).
   */
  async chargeAuthorization(input: {
    email: string;
    amountKobo: number;
    authorizationCode: string;
    reference: string;
  }): Promise<{ status: boolean; message: string; data?: PaystackVerifyResponse['data'] }> {
    return this.request<{ status: boolean; message: string; data?: PaystackVerifyResponse['data'] }>(
      'POST',
      '/transaction/charge_authorization',
      {
        email: input.email,
        amount: input.amountKobo,
        authorization_code: input.authorizationCode,
        reference: input.reference,
      },
    );
  }

  /**
   * List Nigerian banks for bank transfer / OTP payments.
   */
  async listBanks(): Promise<PaystackBank[]> {
    return this.request<PaystackBank[]>('GET', '/bank?country=nigeria&pay_with_bank=false&active=true&perPage=100');
  }

  /**
   * Verify a Paystack webhook signature (HMAC SHA512 using the webhook secret).
   * Returns true when the signature matches.
   */
  verifySignature(rawBody: Buffer | string, signature?: string): boolean {
    if (!signature) return false;
    const body = typeof rawBody === 'string' ? rawBody : rawBody.toString('utf8');
    const expected = createHmac('sha512', this.secretKey).update(body).digest('hex');
    return timingSafeEqual(expected, signature);
  }

  getPublicKey(): string {
    return this.publicKey;
  }
}

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let result = 0;
  for (let i = 0; i < a.length; i++) {
    result |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return result === 0;
}

export function paystackReference(prefix = 'nc'): string {
  const token = randomBytes(12).toString('hex');
  return `${prefix}-${token}`;
}
