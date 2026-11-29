import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Request } from 'express';
import { AppError, IS_PUBLIC_KEY } from '@nairacloud/common';
import { ApiKeyService } from '../api-keys/api-keys.service';
import { AGENT_TOKEN_PREFIX, AgentAuthService } from '../cs-agent/agent-auth.service';
import { AGENT_ONLY_KEY } from '../cs-agent/agent-only.decorator';
import { PARTNER_TOKEN_PREFIX, PartnerAuthService } from './partner-auth.service';
import { JwtAuthGuard } from './jwt-auth.guard';

@Injectable()
export class CombinedAuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly jwtGuard: JwtAuthGuard,
    private readonly apiKeys: ApiKeyService,
    private readonly partnerAuth: PartnerAuthService,
    private readonly agentAuth: AgentAuthService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    const req = context.switchToHttp().getRequest<Request>();
    const path = (req.path ?? '').split('?')[0];
    if (path === '/metrics' || path === '/health' || path === '/ready') {
      return true;
    }

    const header = req.headers.authorization ?? '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : '';
    if (token.startsWith('nc_live_') || token.startsWith('nc_test_')) {
      req.user = await this.apiKeys.authenticate(token);
      return true;
    }
    if (token.startsWith(PARTNER_TOKEN_PREFIX)) {
      req.user = await this.partnerAuth.authenticate(token);
      return true;
    }
    if (token.startsWith(AGENT_TOKEN_PREFIX)) {
      return this.authenticateAgent(context, req, token);
    }
    const result = await this.jwtGuard.canActivate(context);
    return result as boolean;
  }

  private async authenticateAgent(
    context: ExecutionContext,
    req: Request,
    token: string,
  ): Promise<boolean> {
    const meta = await this.agentAuth.authenticate(token);
    const agentOnly = this.reflector.getAllAndOverride<boolean>(AGENT_ONLY_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);

    const customerIdHeader = req.headers['x-nairacloud-customer-id'];
    const customerEmailHeader = req.headers['x-nairacloud-customer-email'];
    const customerId = Array.isArray(customerIdHeader) ? customerIdHeader[0] : customerIdHeader;
    const customerEmail = Array.isArray(customerEmailHeader)
      ? customerEmailHeader[0]
      : customerEmailHeader;

    if (agentOnly && !customerId && !customerEmail) {
      req.user = this.agentAuth.toBootstrapUser(meta);
      return true;
    }

    if (!customerId && !customerEmail) {
      throw new AppError(
        'CUSTOMER_CONTEXT_REQUIRED',
        'CS agent calls require X-NairaCloud-Customer-Id or X-NairaCloud-Customer-Email',
        400,
      );
    }

    const customer = await this.agentAuth.resolveCustomer(customerId, customerEmail);
    req.user = {
      ...customer,
      agentKeyId: meta.keyId,
      agentKeyName: meta.name,
    };
    return true;
  }
}
