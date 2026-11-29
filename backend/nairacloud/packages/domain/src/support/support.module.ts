import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { SupportController } from './support.controller';
import { SupportService } from './support.service';
import { SupportMacrosModule } from './macros/macros.module';
import { AiChatController } from './ai-chat.controller';
import { AiChatService } from './ai-chat.service';

@Module({
  imports: [SupportMacrosModule, ConfigModule],
  controllers: [SupportController, AiChatController],
  providers: [
    SupportService,
    AiChatService,
    { provide: 'GROQ_API_KEY', useFactory: () => process.env.GROQ_API_KEY || '' },
    {
      provide: 'GROQ_MODEL',
      useFactory: () => process.env.GROQ_MODEL || 'qwen/qwen3.8-27b',
    },
  ],
  exports: [SupportService, AiChatService],
})
export class SupportModule {}
