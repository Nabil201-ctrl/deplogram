import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import axios, { AxiosError } from 'axios';

export type MailMessage = {
  to: string;
  subject: string;
  html: string;
  text?: string;
};

function parseFromAddress(raw: string): { email: string; name?: string } {
  const match = raw.match(/^\s*(.*?)\s*<([^>]+)>\s*$/);
  if (match) {
    const name = match[1]?.replace(/^["']|["']$/g, '').trim();
    return name ? { email: match[2].trim(), name } : { email: match[2].trim() };
  }
  return { email: raw.trim() };
}

@Injectable()
export class MailService {
  private readonly logger = new Logger(MailService.name);

  constructor(private readonly config: ConfigService) {}

  async send(message: MailMessage): Promise<void> {
    const provider = this.config.get<string>('EMAIL_PROVIDER', 'console');
    try {
      if (provider === 'resend') {
        await this.sendResend(message);
        return;
      }
      if (provider === 'mailtrap') {
        await this.sendMailtrap(message);
        return;
      }
      this.logger.log(
        `[console-mail] to=${message.to} subject=${message.subject}\n${message.text ?? message.html}`,
      );
    } catch (err) {
      const detail =
        err instanceof AxiosError
          ? JSON.stringify(err.response?.data ?? err.message)
          : err instanceof Error
            ? err.message
            : String(err);
      this.logger.error(`Failed to send mail via ${provider} to=${message.to}: ${detail}`);
      throw err;
    }
  }

  private async sendResend(message: MailMessage): Promise<void> {
    const apiKey = this.config.get<string>('RESEND_API_KEY');
    const from = this.config.get<string>('EMAIL_FROM');
    if (!apiKey) {
      this.logger.warn('RESEND_API_KEY missing; falling back to console');
      this.logger.log(`[console-mail] to=${message.to} subject=${message.subject}`);
      return;
    }
    const { data } = await axios.post(
      'https://api.resend.com/emails',
      {
        from,
        to: [message.to],
        subject: message.subject,
        html: message.html,
        text: message.text,
      },
      { headers: { Authorization: `Bearer ${apiKey}` }, timeout: 15_000 },
    );
    this.logger.log(
      `Resend accepted mail to=${message.to} subject=${message.subject} id=${data?.id ?? 'n/a'}`,
    );
  }

  private async sendMailtrap(message: MailMessage): Promise<void> {
    const token = this.config.get<string>('MAILTRAP_API_TOKEN');
    const fromRaw = this.config.get<string>('EMAIL_FROM', 'NairaCloud <support@nairacloud.xyz>');
    if (!token) {
      this.logger.warn('MAILTRAP_API_TOKEN missing; falling back to console');
      this.logger.log(`[console-mail] to=${message.to} subject=${message.subject}`);
      return;
    }
    const payload = {
      from: parseFromAddress(fromRaw),
      to: [{ email: message.to }],
      subject: message.subject,
      html: message.html,
      text: message.text ?? message.html.replace(/<[^>]+>/g, ' '),
      category: 'Transactional',
    };
    const { data } = await axios.post('https://send.api.mailtrap.io/api/send', payload, {
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      timeout: 15_000,
    });
    this.logger.log(
      `Mailtrap accepted mail to=${message.to} subject=${message.subject} id=${JSON.stringify(data?.message_ids ?? data)}`,
    );
  }
}
