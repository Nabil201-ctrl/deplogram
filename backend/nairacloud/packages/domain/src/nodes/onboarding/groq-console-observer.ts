import axios from 'axios';
import { Logger } from '@nestjs/common';

const logger = new Logger('GroqConsoleObserver');

/** Values the operator typed on Add node. Used only to answer a matching prompt. */
export type PromptContext = {
  user?: string;
  password?: string;
  host?: string;
};

export type ConsolePromptDecision = {
  shouldInput: boolean;
  inputText?: string;
  /** Safe label for logs and the live console. Never the password itself. */
  displayText?: string;
  reason?: string;
  /** groq = model chose the keystrokes; pattern = a known prompt, no model call. */
  source?: 'groq' | 'pattern';
  /** True when a prompt was seen but the agent had nothing safe to type. */
  held?: boolean;
};

const HOST_KEY_PROMPT =
  /are you sure you want to continue connecting|yes\/no\/\[fingerprint\]|authenticity of host .{0,80} can(?:no|')?t be established/i;
const YES_NO = /\(yes\/no(?:\/\[fingerprint\])?\)|\[yes\/no\]/i;
const Y_N = /\[y\/n\]|\(y\/n\)/i;
const PRESS_ENTER = /press \[?enter\]?( to continue)?/i;
const CONTINUE =
  /do you want to continue\?|proceed with installation\?|overwrite \?|accept(?: the)? terms\?|configuration file .* \?/i;
const PASSWORD = /(?:\[sudo\]\s*)?(?:password|passphrase)\b/i;
const USERNAME = /^(?:login|username|user name)\s*:?\s*$/i;

/**
 * Deterministic answers for prompts we know how to handle.
 * Host-key checks are accepted with "yes". Password and username prompts
 * are filled from the Add node form — never invented, and never sent to the model.
 */
export function decideKnownPrompt(
  consoleBuffer: string,
  ctx: PromptContext = {},
): ConsolePromptDecision | null {
  const trimmed = consoleBuffer.trim();
  if (!trimmed) return null;
  const lastLines = trimmed.split('\n').slice(-8).join('\n');
  const tail = (lastLines.split('\n').pop() ?? '').trim();

  const askingYesNo = YES_NO.test(tail) || Y_N.test(tail);
  if (PASSWORD.test(tail) && !askingYesNo) {
    if (ctx.password) {
      return {
        shouldInput: true,
        inputText: `${ctx.password}\n`,
        displayText: 'SSH password',
        source: 'pattern',
        reason: 'Password prompt — typed the SSH password from Add node',
      };
    }
    return {
      shouldInput: false,
      held: true,
      source: 'pattern',
      reason: 'Password prompt — Add node has no SSH password to type',
    };
  }

  if (USERNAME.test(tail) && ctx.user) {
    return {
      shouldInput: true,
      inputText: `${ctx.user}\n`,
      displayText: ctx.user,
      source: 'pattern',
      reason: 'Username prompt — typed the SSH user from Add node',
    };
  }

  if (
    HOST_KEY_PROMPT.test(lastLines) &&
    (YES_NO.test(lastLines) || /continue connecting/i.test(lastLines))
  ) {
    return {
      shouldInput: true,
      inputText: 'yes\n',
      source: 'pattern',
      reason: 'SSH host-key check — answered yes (fingerprint prompt)',
    };
  }

  if (PRESS_ENTER.test(tail)) {
    return {
      shouldInput: true,
      inputText: '\n',
      source: 'pattern',
      reason: 'Enter-to-continue prompt',
    };
  }

  if (YES_NO.test(tail)) {
    return {
      shouldInput: true,
      inputText: 'yes\n',
      source: 'pattern',
      reason: 'yes/no prompt — answered yes',
    };
  }

  if (Y_N.test(tail) || CONTINUE.test(tail)) {
    return {
      shouldInput: true,
      inputText: 'y\n',
      source: 'pattern',
      reason: 'Confirmation prompt — answered y',
    };
  }

  return null;
}

/** True when the quiet tail looks like something is waiting on a keystroke. */
export function looksLikePrompt(consoleBuffer: string): boolean {
  const trimmed = consoleBuffer.trim();
  if (!trimmed) return false;
  if (decideKnownPrompt(trimmed)) return true;
  const tail = (trimmed.split('\n').pop() ?? '').trim();
  if (!tail || tail.length > 240) return false;
  if (/[#$]\s*$/.test(tail) && !/[?]/.test(tail)) return false;
  return /\?\s*$/.test(tail) || /:\s*$/.test(tail);
}

/** Only yes / no / y / n / bare Enter. Anything else is dropped. */
export function sanitizeAutoInput(raw: string): string | null {
  const line = raw.replace(/[\r\0]/g, '').replace(/\n+$/, '');
  if (line.length > 8) return null;
  if (!/^(yes|no|y|n)?$/i.test(line)) return null;
  return `${line}\n`;
}

/**
 * Decide whether the SSH session is blocked on a prompt.
 * Known prompts are answered immediately. Ambiguous ones go to Groq.
 * The model may only reply yes/no/y/n/Enter — it cannot inject a command.
 */
export function redactSecrets(text: string, ctx: PromptContext = {}): string {
  if (!ctx.password || ctx.password.length < 4 || !text.includes(ctx.password)) return text;
  return text.split(ctx.password).join('••••••');
}

export async function analyzeConsoleOutput(
  consoleBuffer: string,
  ctx: PromptContext = {},
): Promise<ConsolePromptDecision> {
  const known = decideKnownPrompt(consoleBuffer, ctx);
  if (known) return known;
  if (!looksLikePrompt(consoleBuffer)) return { shouldInput: false };

  const lastLines = redactSecrets(consoleBuffer, ctx)
    .trim()
    .split('\n')
    .slice(-8)
    .join('\n')
    .slice(-1500);
  const apiKey = process.env.GROQ_API_KEY;
  const model = process.env.GROQ_MODEL || 'qwen/qwen3.8-27b';
  if (!apiKey) return { shouldInput: false };

  try {
    const response = await axios.post(
      'https://api.groq.com/openai/v1/chat/completions',
      {
        model,
        messages: [
          {
            role: 'system',
            content: [
              'You watch an SSH session for an automated host onboarding tool.',
              'Decide if the console is paused waiting for a human keystroke.',
              'Reply ONLY with JSON: {"isWaiting": boolean, "input": string, "reason": string}.',
              'If waiting, input must be exactly one of: "yes", "y", "no", "n", or "" (Enter).',
              'Host-key / fingerprint prompts ("Are you sure you want to continue connecting") → input "yes".',
              'Never type a password, passphrase, fingerprint hash, or shell command.',
              'If the output is still streaming or is a finished command, isWaiting false.',
            ].join(' '),
          },
          {
            role: 'user',
            content: `Console window:\n\`\`\`\n${lastLines}\n\`\`\``,
          },
        ],
        temperature: 0,
        response_format: { type: 'json_object' },
      },
      {
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        timeout: 3500,
      },
    );

    const resText = response.data?.choices?.[0]?.message?.content;
    if (!resText) return { shouldInput: false };
    const parsed = JSON.parse(resText) as { isWaiting?: boolean; input?: string; reason?: string };
    if (!parsed.isWaiting) return { shouldInput: false, source: 'groq', reason: parsed.reason };
    if (typeof parsed.input !== 'string') return { shouldInput: false };
    const inputText = sanitizeAutoInput(parsed.input);
    if (!inputText) {
      logger.warn('Groq proposed an input that is not yes/no/enter — ignored');
      return { shouldInput: false, source: 'groq', reason: 'Rejected unsafe model input' };
    }
    return {
      shouldInput: true,
      inputText,
      source: 'groq',
      reason: parsed.reason || 'Groq answered the prompt',
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logger.warn(`Groq API evaluation failed (${msg})`);
    return { shouldInput: false };
  }
}
