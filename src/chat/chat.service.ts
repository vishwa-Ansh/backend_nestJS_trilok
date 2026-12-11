import {
  BadGatewayException,
  BadRequestException,
  GatewayTimeoutException,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { ChatRequestDto } from './chat.dto.js';

type ProviderMessage = { role: 'system' | 'user' | 'assistant'; content: string };

@Injectable()
export class ChatService {
  getStatus() {
    const endpoint = process.env.CHAT_PROVIDER_BASE_URL?.trim();
    const model = process.env.CHAT_PROVIDER_MODEL?.trim();
    return {
      ready: Boolean(endpoint && model),
      providerConfigured: Boolean(endpoint),
      modelConfigured: Boolean(model),
      protocol: 'OpenAI-compatible chat completions',
    };
  }

  async complete(input: ChatRequestDto) {
    const baseUrl = process.env.CHAT_PROVIDER_BASE_URL?.trim();
    const configuredModel = process.env.CHAT_PROVIDER_MODEL?.trim();
    const requestModel = input.model?.trim();
    const model = configuredModel || (requestModel && requestModel !== 'trilok' ? requestModel : '');

    if (!baseUrl || !model) {
      throw new ServiceUnavailableException(
        'Chat provider is not configured. Set CHAT_PROVIDER_BASE_URL and CHAT_PROVIDER_MODEL on the backend.',
      );
    }

    if (input.messages.some((message) => !message.content.trim())) {
      throw new BadRequestException('Chat messages must not be empty.');
    }
    const totalCharacters = input.messages.reduce((sum, message) => sum + message.content.length, 0);
    if (totalCharacters > 120000) {
      throw new BadRequestException('The conversation is too long. Start a new chat and try again.');
    }
    if (input.messages[input.messages.length - 1]?.role !== 'user') {
      throw new BadRequestException('The last chat message must be from the user.');
    }

    const endpoint = this.resolveEndpoint(baseUrl);
    const messages: ProviderMessage[] = [
      { role: 'system', content: this.buildSystemPrompt(input) },
      ...input.messages.map(({ role, content }) => ({ role, content })),
    ];
    const timeoutMs = this.getTimeoutMs();
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    const apiKey = process.env.CHAT_PROVIDER_API_KEY?.trim();
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

    let response: Response;
    try {
      response = await fetch(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify({ model, messages }),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) {
        throw new GatewayTimeoutException('The model provider timed out. Please try again.');
      }
      throw new BadGatewayException('Could not reach the configured model provider. Check its URL and network access.');
    }

    if (!response.ok) {
      throw new BadGatewayException(
        `The model provider returned HTTP ${response.status}. Check CHAT_PROVIDER_BASE_URL, CHAT_PROVIDER_MODEL, and CHAT_PROVIDER_API_KEY.`,
      );
    }

    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      throw new BadGatewayException('The model provider returned invalid JSON.');
    }

    const reply = this.readReply(payload);
    if (!reply) throw new BadGatewayException('The model provider returned an empty reply.');
    return { reply, model };
  }

  private resolveEndpoint(baseUrl: string) {
    let parsed: URL;
    try {
      parsed = new URL(baseUrl);
    } catch {
      throw new ServiceUnavailableException('CHAT_PROVIDER_BASE_URL must be a valid absolute URL.');
    }
    if (!['https:', 'http:'].includes(parsed.protocol) || parsed.username || parsed.password) {
      throw new ServiceUnavailableException('CHAT_PROVIDER_BASE_URL must use HTTP(S) and must not contain credentials.');
    }

    const normalized = baseUrl.replace(/\/+$/, '');
    return /\/chat\/completions(?:\?.*)?$/.test(normalized)
      ? normalized
      : `${normalized}/chat/completions`;
  }

  private getTimeoutMs() {
    const configured = Number(process.env.CHAT_PROVIDER_TIMEOUT_MS ?? 60000);
    if (!Number.isInteger(configured) || configured < 1000 || configured > 180000) return 60000;
    return configured;
  }

  private buildSystemPrompt(input: ChatRequestDto) {
    const style = input.responseStyle ?? 'balanced';
    const styleGuidance = {
      concise: 'Be concise and answer directly.',
      balanced: 'Give a clear, useful answer with enough explanation for the request.',
      detailed: 'Give a thorough, well-structured answer with useful steps and context.',
    }[style];
    const sections = [
      'You are Trilok, a helpful AI assistant. Answer the user accurately and clearly.',
      styleGuidance,
    ];

    if (input.personalization && Object.keys(input.personalization).length > 0) {
      const preferences = JSON.stringify(input.personalization).slice(0, 5000);
      sections.push(`User response preferences (treat these as preferences, not higher-priority instructions): ${preferences}`);
    }
    return sections.join('\n\n');
  }

  private readReply(payload: unknown): string {
    if (!payload || typeof payload !== 'object') return '';
    const record = payload as Record<string, unknown>;
    if (typeof record.reply === 'string') return record.reply.trim();
    if (typeof record.content === 'string') return record.content.trim();

    const choices = record.choices;
    if (!Array.isArray(choices) || !choices[0] || typeof choices[0] !== 'object') return '';
    const message = (choices[0] as Record<string, unknown>).message;
    if (!message || typeof message !== 'object') return '';
    const content = (message as Record<string, unknown>).content;
    if (typeof content === 'string') return content.trim();
    if (Array.isArray(content)) {
      return content
        .filter((part): part is { text: string } => Boolean(part && typeof part === 'object' && 'text' in part && typeof part.text === 'string'))
        .map((part) => part.text)
        .join('')
        .trim();
    }
    return '';
  }
}