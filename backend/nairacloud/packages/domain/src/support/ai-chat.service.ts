import { Inject, Injectable, Logger } from '@nestjs/common';
import axios from 'axios';

export interface ChatMessage {
  role: 'user' | 'assistant' | 'system';
  content: string;
}

export interface ChatResponse {
  message: string;
  usage?: {
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
  };
}

@Injectable()
export class AiChatService {
  private readonly logger = new Logger(AiChatService.name);
  private readonly apiKey: string;
  private readonly model: string;

  constructor(@Inject('GROQ_API_KEY') apiKey: string, @Inject('GROQ_MODEL') model: string) {
    this.apiKey = apiKey;
    this.model = model;
  }

  async chat(messages: ChatMessage[], systemPrompt?: string): Promise<ChatResponse> {
    if (!this.apiKey) {
      return {
        message: "I'm currently unavailable. Please create a support ticket for assistance.",
      };
    }

    const systemMessage: ChatMessage = {
      role: 'system',
      content: systemPrompt || this.getDefaultSystemPrompt(),
    };

    const formattedMessages = [systemMessage, ...messages];

    try {
      const response = await axios.post(
        'https://api.groq.com/openai/v1/chat/completions',
        {
          model: this.model,
          messages: formattedMessages,
          temperature: 0.7,
          max_tokens: 1000,
        },
        {
          headers: {
            Authorization: `Bearer ${this.apiKey}`,
            'Content-Type': 'application/json',
          },
          timeout: 10000,
        },
      );

      const content = response.data?.choices?.[0]?.message?.content;
      const usage = response.data?.usage;

      if (!content) {
        throw new Error('No response from Groq');
      }

      return {
        message: content,
        usage: usage
          ? {
              promptTokens: usage.prompt_tokens,
              completionTokens: usage.completion_tokens,
              totalTokens: usage.total_tokens,
            }
          : undefined,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.error(`Groq chat failed: ${msg}`);
      return {
        message: "I'm having trouble connecting. Please try again or create a support ticket.",
      };
    }
  }

  /**
   * One-shot completion used to explain structured data in internal emails.
   * Unlike `chat`, this returns null (never a canned apology message) when the
   * model is unavailable, so callers can cleanly omit the section.
   */
  async explain(
    systemPrompt: string,
    userContent: string,
    maxTokens = 600,
  ): Promise<string | null> {
    if (!this.apiKey) return null;
    try {
      const response = await axios.post(
        'https://api.groq.com/openai/v1/chat/completions',
        {
          model: this.model,
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userContent },
          ],
          temperature: 0.2,
          max_tokens: maxTokens,
        },
        {
          headers: {
            Authorization: `Bearer ${this.apiKey}`,
            'Content-Type': 'application/json',
          },
          timeout: 8000,
        },
      );
      const content = response.data?.choices?.[0]?.message?.content;
      return typeof content === 'string' && content.trim() ? content.trim() : null;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.warn(`Groq explain failed: ${msg}`);
      return null;
    }
  }

  private getDefaultSystemPrompt(): string {
    return [
      'You are NairaCloud Support Assistant, an AI helper for NairaCloud customers.',
      'NairaCloud provides cloud servers (instances) priced in Nigerian Naira, paid via Paystack.',
      'Key facts:',
      '- Instances run Ubuntu 22.04, Ubuntu 24.04, or Debian 12',
      '- SSH access on unique ports (e.g., 22000), same IP/port across rebuilds',
      '- Plans: FREE (trial), STARTER, BASIC, STANDARD, PRO',
      '- Billed monthly in Naira; plan changes apply immediately',
      '- 3-day grace period for failed payments, then suspend (14 days before delete)',
      '- API at api.nairacloud.xyz with nc_live_ keys',
      '- No browser console yet; SSH is primary access',
      '- Port 25 blocked; use SendGrid/Postmark/SES for email',
      'Be concise, helpful, and specific. If unsure, suggest creating a ticket.',
      'Never share or ask for passwords, API keys, or private SSH keys.',
    ].join(' ');
  }
}
