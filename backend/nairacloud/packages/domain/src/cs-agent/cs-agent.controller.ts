import { Controller, Get, Param, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { IsEmail, IsOptional, IsString } from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { Audit, AppError, CurrentUser, type AuthenticatedUser } from '@nairacloud/common';
import { AgentAuthService } from './agent-auth.service';
import { AgentOnly } from './agent-only.decorator';
import { IdentityVerificationService } from '../identity/identity.service';

class LookupCustomerQuery {
  @ApiPropertyOptional({ description: 'Customer user id' })
  @IsOptional()
  @IsString()
  id?: string;

  @ApiPropertyOptional({ description: 'Customer email (case-insensitive)' })
  @IsOptional()
  @IsEmail()
  email?: string;
}

class CheckIdentityQuery {
  @ApiPropertyOptional({ description: 'Verification session id from POST /identity/verify' })
  @IsOptional()
  @IsString()
  sessionId?: string;

  @ApiPropertyOptional({ description: 'Customer email to check' })
  @IsOptional()
  @IsEmail()
  email?: string;
}

@ApiTags('CS Agent')
@ApiBearerAuth('bearer')
@AgentOnly()
@Controller('cs-agent')
export class CsAgentController {
  constructor(
    private readonly agents: AgentAuthService,
    private readonly identity: IdentityVerificationService,
  ) {}

  @Get('customers')
  @Audit({ action: 'cs_agent.customer_lookup', resource: 'User' })
  @ApiOperation({
    summary:
      'Look up a customer by id or email (CS agent key only; no customer context header required)',
  })
  lookup(@CurrentUser() _user: AuthenticatedUser, @Query() q: LookupCustomerQuery) {
    return this.agents.lookupCustomer(q);
  }

  @Get('customers/:id')
  @Audit({ action: 'cs_agent.customer_summary', resource: 'User' })
  @ApiOperation({ summary: 'Customer account summary for the CS agent' })
  summary(@Param('id') id: string) {
    return this.agents.customerSummary(id);
  }

  @Get('identity')
  @Audit({ action: 'cs_agent.identity_check', resource: 'IdentityVerificationSession' })
  @ApiOperation({
    summary:
      'Check whether an email is verified. Provide sessionId from the bot flow, or email to check latest session.',
  })
  async checkIdentity(@Query() q: CheckIdentityQuery) {
    if (!q.sessionId && !q.email) {
      throw new AppError('BAD_REQUEST', 'Provide sessionId or email', 400);
    }
    if (q.sessionId) {
      return this.identity.check(q.sessionId);
    }
    const session = await this.identity.checkByEmail(q.email!);
    return { verified: session !== null, ...(session ?? {}) };
  }
}
