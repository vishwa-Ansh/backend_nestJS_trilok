import { Body, Controller, Get, Post, Res } from '@nestjs/common';
import type { Response } from 'express';
import { ChatRequestDto, ChatToolsRequestDto } from './chat.dto.js';
import { ChatService } from './chat.service.js';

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
        response.write(`data: ${JSON.stringify(event)}\n\n`);
      }
      if (!response.destroyed) response.write('data: [DONE]\n\n');
    } catch (error) {
      const message = error instanceof Error ? error.message : 'The code workflow failed.';
      if (!response.destroyed) response.write(`data: ${JSON.stringify({ type: 'error', message })}\n\n`);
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
      response.write(`data: ${JSON.stringify({ type: 'activity', status: 'understanding' })}\n\n`);
      const stream = await this.chatService.openStream(body, abortController.signal, (status) => {
        if (!response.destroyed && !abortController.signal.aborted) response.write(`data: ${JSON.stringify({ type: 'activity', status })}\n\n`);
      }, (event) => {
        if (!response.destroyed && !abortController.signal.aborted) response.write(`data: ${JSON.stringify(event)}\n\n`);
      });
      let generated = false;
      for await (const delta of stream) {
        if (response.destroyed || abortController.signal.aborted) break;
        if (!generated) {
          generated = true;
          response.write(`data: ${JSON.stringify({ type: 'status', status: 'generating' })}\n\n`);
        }
        response.write(`data: ${JSON.stringify({ type: 'token', content: delta, delta })}\n\n`);
      }
      if (!response.destroyed && !abortController.signal.aborted) {
        response.write(`data: ${JSON.stringify({ type: 'done' })}\n\n`);
        response.write('data: [DONE]\n\n');
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : 'The model stream failed.';
      if (!response.destroyed && !abortController.signal.aborted) {
        response.write(`data: ${JSON.stringify({ type: 'error', message, error: message })}\n\n`);
      }
    } finally {
      response.end();
    }
  }
}
