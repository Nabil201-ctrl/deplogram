import { Body, Controller, Post } from '@nestjs/common';
import { ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { IsArray, IsOptional, IsString, ValidateNested } from 'class-validator';
import { Type } from 'class-transformer';
import { CurrentUser, type AuthenticatedUser } from '@nairacloud/common';
import { AiChatService, ChatMessage } from './ai-chat.service';

class ChatMessageDto {
  @IsString()
  role!: 'user' | 'assistant' | 'system';

  @IsString()
  content!: string;
}

class ChatRequestDto {
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ChatMessageDto)
  messages!: ChatMessageDto[];

  @IsString()
  @IsOptional()
  systemPrompt?: string;
}

@ApiTags('Support')
@ApiCookieAuth('access-cookie')
@Controller('support/chat')
export class AiChatController {
  constructor(private readonly aiChat: AiChatService) {}

  @Post()
  @ApiOperation({ summary: 'Send message to AI support assistant' })
  async chat(@CurrentUser() user: AuthenticatedUser, @Body() dto: ChatRequestDto) {
    return this.aiChat.chat(dto.messages, dto.systemPrompt);
  }
}
