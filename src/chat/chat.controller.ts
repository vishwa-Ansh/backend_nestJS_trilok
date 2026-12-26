import { Body, Controller, Get, Post, Res } from '@nestjs/common';
import type { Response } from 'express';
import { ChatRequestDto, ChatToolsRequestDto } from './chat.dto.js';
import { ChatService } from './chat.service.js';
import { writeSse, writeSseError } from '../common/sse.js';

@Controller('chat')
export class ChatController {
  constructor(private readonly chatService: ChatService) {}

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
  async codeWorkflow(@Body() body: ChatRequestDto, @Res() response: Response) {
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
      for await (const event of stream) {
        if (response.destroyed) break;
        await writeSse(response, event);
      }
      if (!response.destroyed) await writeSse(response, '[DONE]');
    } catch (error) {
      if (!response.destroyed) await writeSseError(response, error);
    } finally { response.end(); }
  }

  @Post()
  async complete(@Body() body: ChatRequestDto, @Res() response: Response) {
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
      });
      let generated = false;
      for await (const delta of stream) {
        if (response.destroyed || abortController.signal.aborted) break;
        if (!generated) {
          generated = true;
          await writeSse(response, { type: 'status', status: 'generating' });
        }
        await writeSse(response, { type: 'token', content: delta, delta });
      }
      if (!response.destroyed && !abortController.signal.aborted) {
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
