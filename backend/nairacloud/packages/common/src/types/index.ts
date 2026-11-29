export type JwtPayload = {
  sub: string;
  email: string;
  role: 'CUSTOMER' | 'ADMIN' | 'SUPPORT' | 'PARTNER';
  orgId: string;
  typ: 'access' | 'refresh';
  /** Account status at issuance. Only ACTIVE accounts may hold a session. */
  status?: string;
  /** Whether the session has completed an MFA challenge. Only meaningful for interactive JWT sessions. */
  mfa?: boolean;
};

export type AuthenticatedUser = {
  id: string;
  email: string;
  role: 'CUSTOMER' | 'ADMIN' | 'SUPPORT' | 'PARTNER';
  orgId: string;
  name: string | null;
  status: string;
  authMethod: 'jwt' | 'api_key' | 'partner_token' | 'agent_key';
  /** Present when authMethod is agent_key (n8n / CS AI service credential). */
  agentKeyId?: string;
  agentKeyName?: string;
  /** Whether this interactive session has completed an MFA challenge. */
  mfa: boolean;
};

export type ApiErrorBody = {
  success: false;
  error: {
    code: string;
    message: string;
    details?: unknown;
  };
  requestId?: string;
};

export type ApiSuccessBody<T> = {
  success: true;
  data: T;
  meta?: Record<string, unknown>;
  requestId?: string;
};

export class AppError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly status = 400,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = 'AppError';
  }
}
