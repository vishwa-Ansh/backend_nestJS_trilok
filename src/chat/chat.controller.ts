import { Body, Controller, Get, Post, Req, Res, UnauthorizedException, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { ChatRequestDto, ChatToolsRequestDto } from './chat.dto.js';
import { ChatService, type CodeWorkflowEvent } from './chat.service.js';
import { writeSse, writeSseError } from '../common/sse.js';
import { OptionalAuthGuard } from '../auth/optional-auth.guard.js';
import { ConversationsService } from '../conversations/conversations.service.js';
import { DeveloperChatGuard } from '../agent-engine/developer-access.guard.js';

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
    let savedAssistantMessageId: string | undefined;
    const files = new Map<string, { path: string; responsibility: string; content: string; status: 'queued' | 'working' | 'complete' | 'stopped' }>();
    let summary = '';
    let stage = 'Planning project structure';
    if (body.conversationId) {
      if (!request.user?.userId) throw new UnauthorizedException('Sign in to use a saved conversation.');
      const latestMessage = body.messages.at(-1);
      if (!latestMessage || latestMessage.role !== 'user') throw new UnauthorizedException('A saved chat request must end with a user message.');
      await this.conversations.appendMessage(request.user.userId, body.conversationId, latestMessage);
      const placeholder = await this.conversations.appendMessage(request.user.userId, body.conversationId, { role: 'assistant', content: 'Project generation is in progress.' });
      savedAssistantMessageId = placeholder.id;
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
      for await (const event of stream) {
        if (response.destroyed) break;
        const workflowEvent = event as CodeWorkflowEvent;
        if (workflowEvent.type === 'status') stage = workflowEvent.message;
        if (workflowEvent.type === 'plan') {
          files.clear();
          for (const file of workflowEvent.files) files.set(file.path, { ...file, content: '', status: 'queued' });
        }
        if (workflowEvent.type === 'agent_start') {
          const file = files.get(workflowEvent.path);
          if (file) { file.responsibility = workflowEvent.responsibility; file.content = ''; file.status = 'working'; }
        }
        if (workflowEvent.type === 'agent_delta') {
          const file = files.get(workflowEvent.path);
          if (file) file.content += workflowEvent.delta;
        }
        if (workflowEvent.type === 'agent_done') {
          const file = files.get(workflowEvent.path);
          if (file) file.status = 'complete';
        }
        if (workflowEvent.type === 'summary_delta') summary += workflowEvent.delta;
        if (event && typeof event === 'object' && 'type' in event && event.type === 'complete' && body.conversationId && request.user?.userId && savedAssistantMessageId) {
          await this.conversations.updateAssistantMessage(request.user.userId, body.conversationId, savedAssistantMessageId, (summary.trim() || 'Project files have been generated.').slice(0, 20_000));
          const completedFiles = [...files.values()];
          if (completedFiles.length) await this.conversations.saveWorkspaces(request.user.userId, body.conversationId, [{ content: (summary.trim() || 'Project files have been generated.').slice(0, 20_000), workspace: { files: completedFiles, status: 'complete', stage: 'All file agents finished' } }]);
        }
        await writeSse(response, event);
      }
      if (!response.destroyed) await writeSse(response, '[DONE]');
    } catch (error) {
      if (body.conversationId && request.user?.userId && savedAssistantMessageId) {
        await this.conversations.updateAssistantMessage(request.user.userId, body.conversationId, savedAssistantMessageId, 'Project generation was interrupted. Generated files available so far are saved with this conversation.').catch(() => undefined);
        const partialFiles = [...files.values()].map((file) => ({ ...file, status: file.status === 'complete' ? 'complete' as const : 'stopped' as const }));
        if (partialFiles.length) await this.conversations.saveWorkspaces(request.user.userId, body.conversationId, [{ content: 'Project generation was interrupted. Generated files available so far are saved with this conversation.', workspace: { files: partialFiles, status: 'stopped', stage } }]).catch(() => undefined);
      }
      if (!response.destroyed) await writeSseError(response, error);
    } finally { response.end(); }
  }

  @Post()
  @UseGuards(OptionalAuthGuard, DeveloperChatGuard)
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
