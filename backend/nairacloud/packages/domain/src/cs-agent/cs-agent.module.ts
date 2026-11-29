import { Module } from '@nestjs/common';
import { AgentAuthService } from './agent-auth.service';
import { AgentMutationGuard } from './agent-mutation.guard';
import { CsAgentController } from './cs-agent.controller';
import { IdentityVerificationModule } from '../identity/identity.module';

@Module({
  imports: [IdentityVerificationModule],
  controllers: [CsAgentController],
  providers: [AgentAuthService, AgentMutationGuard],
  exports: [AgentAuthService, AgentMutationGuard],
})
export class CsAgentModule {}
