import { Body, Controller, Get, Post, Req, Res, UnauthorizedException, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { ChatRequestDto, ChatToolsRequestDto } from './chat.dto.js';
import { ChatService } from './chat.service.js';
import { writeSse, writeSseError } from '../common/sse.js';
import { OptionalAuthGuard } from '../auth/optional-auth.guard.js';
import { ConversationsService } from '../conversations/conversations.service.js';

@Controller('chat')
export class ChatController {
  constructor(private readonly chatService: ChatService, private readonly conversations: ConversationsService) {}

  @Get('status')
  getStatus() {
    return this.chatService.getStatus();
  }

  @Get('tools')
  getAgentTools() {
    return this.chatService.listAgentTools();
  }

  @Post('tools')
  connectAgentTools(@Body() body: ChatToolsRequestDto) {
    return this.chatService.listAgentTools(body.servers);
  }

  @Post('code')
  @UseGuards(OptionalAuthGuard)
  async codeWorkflow(@Body() body: ChatRequestDto, @Req() request: Request, @Res() response: Response) {
    if (body.conversationId) {
      if (!request.user?.userId) throw new UnauthorizedException('Sign in to use a saved conversation.');
      const latestMessage = body.messages.at(-1);
      if (!latestMessage || latestMessage.role !== 'user') throw new UnauthorizedException('A saved chat request must end with a user message.');
      await this.conversations.appendMessage(request.user.userId, body.conversationId, latestMessage);
      body.projectContext = await this.conversations.projectContext(request.user.userId, body.conversationId);
    }
    const abortController = new AbortController();
    response.on('close', () => {
      if (!response.writableEnded) abortController.abort();
    });
    const stream = this.chatService.openCodeWorkflow(body, abortController.signal);
    response.status(200);
    response.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    response.setHeader('Cache-Control', 'no-cache, no-transform');
    response.setHeader('Connection', 'keep-alive');
    response.setHeader('X-Accel-Buffering', 'no');
    response.flushHeaders();
    try {
      let summary = '';
      for await (const event of stream) {
        if (response.destroyed) break;
        if (event && typeof event === 'object' && 'type' in event && event.type === 'summary_delta' && 'delta' in event && typeof event.delta === 'string') summary += event.delta;
        if (event && typeof event === 'object' && 'type' in event && event.type === 'complete' && body.conversationId && request.user?.userId && summary.trim()) {
          await this.conversations.appendMessage(request.user.userId, body.conversationId, { role: 'assistant', content: summary.slice(0, 20_000) });
        }
        await writeSse(response, event);
      }
      if (!response.destroyed) await writeSse(response, '[DONE]');
    } catch (error) {
      if (!response.destroyed) await writeSseError(response, error);
    } finally { response.end(); }
  }

  @Post()
  @UseGuards(OptionalAuthGuard)
  async complete(@Body() body: ChatRequestDto, @Req() request: Request, @Res() response: Response) {
    let savedUserMessageId: string | undefined;
    if (body.conversationId) {
      if (!request.user?.userId) throw new UnauthorizedException('Sign in to use a saved conversation.');
      const latestMessage = body.messages.at(-1);
      if (!latestMessage || latestMessage.role !== 'user') throw new UnauthorizedException('A saved chat request must end with a user message.');
      const savedMessage = await this.conversations.appendMessage(request.user.userId, body.conversationId, latestMessage);
      savedUserMessageId = savedMessage.id;
      body.projectContext = await this.conversations.projectContext(request.user.userId, body.conversationId);
    }
    const abortController = new AbortController();
    response.on('close', () => {
      if (!response.writableEnded) abortController.abort();
    });

    response.status(200);
    response.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    response.setHeader('Cache-Control', 'no-cache, no-transform');
    response.setHeader('Connection', 'keep-alive');
    response.setHeader('X-Accel-Buffering', 'no');
    response.flushHeaders();

    try {
      await writeSse(response, { type: 'activity', status: 'understanding' });
      const stream = await this.chatService.openStream(body, abortController.signal, (status) => {
        if (!response.destroyed && !abortController.signal.aborted) void writeSse(response, { type: 'activity', status }).catch(() => abortController.abort());
      }, (event) => {
        if (!response.destroyed && !abortController.signal.aborted) void writeSse(response, event).catch(() => abortController.abort());
      }, { userId: request.user?.userId, messageId: savedUserMessageId });
      let generated = false;
      let assistantReply = '';
      for await (const delta of stream) {
        if (response.destroyed || abortController.signal.aborted) break;
        if (!generated) {
          generated = true;
          await writeSse(response, { type: 'status', status: 'generating' });
        }
        assistantReply += delta;
        await writeSse(response, { type: 'token', content: delta, delta });
      }
      if (!response.destroyed && !abortController.signal.aborted) {
        if (body.conversationId && request.user?.userId && assistantReply.trim()) {
          await this.conversations.appendMessage(request.user.userId, body.conversationId, { role: 'assistant', content: assistantReply.slice(0, 20_000) });
        }
        await writeSse(response, { type: 'done' });
        await writeSse(response, '[DONE]');
      }
    } catch (error) {
      if (!response.destroyed && !abortController.signal.aborted) {
        await writeSseError(response, error);
      }
    } finally {
      response.end();
    }
  }
}
