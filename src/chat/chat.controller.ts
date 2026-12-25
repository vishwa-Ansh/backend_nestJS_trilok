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
    response.on('close', () => abortController.abort());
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
    const stream = await this.chatService.openStream(body);

    response.status(200);
    response.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    response.setHeader('Cache-Control', 'no-cache, no-transform');
    response.setHeader('Connection', 'keep-alive');
    response.setHeader('X-Accel-Buffering', 'no');
    response.flushHeaders();

    try {
      for await (const delta of stream) {
        response.write(`data: ${JSON.stringify({ delta })}\n\n`);
      }
      response.write('data: [DONE]\n\n');
    } catch (error) {
      const message = error instanceof Error ? error.message : 'The model stream failed.';
      response.write(`data: ${JSON.stringify({ error: message })}\n\n`);
    } finally {
      response.end();
    }
  }
}
