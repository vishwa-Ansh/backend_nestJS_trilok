import { Body, ConflictException, Controller, Get, NotFoundException, Post, Req, Res, UnauthorizedException, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { randomUUID } from 'node:crypto';
import { ChatRequestDto, ChatToolsRequestDto } from './chat.dto.js';
import { ChatService, type CodeWorkflowEvent } from './chat.service.js';
import { writeSse, writeSseError } from '../common/sse.js';
import { OptionalAuthGuard } from '../auth/optional-auth.guard.js';
import { ConversationsService, type PersistedContentBlock } from '../conversations/conversations.service.js';
import { DeveloperChatGuard } from '../agent-engine/developer-access.guard.js';

const INTERRUPTED_RESPONSE_MARKER = '\u2063[TRILOK_RESPONSE_INCOMPLETE]';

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
    let savedUserMessageId: string | undefined;
    const files = new Map<string, { path: string; responsibility: string; content: string; status: 'queued' | 'working' | 'complete' | 'stopped' }>();
    let summary = '';
    let stage = 'Planning project structure';
    let workflowCompleted = false;
    if (body.conversationId) {
      if (!request.user?.userId) throw new UnauthorizedException('Sign in to use a saved conversation.');
      const latestMessage = body.messages.at(-1);
      if (!latestMessage || latestMessage.role !== 'user') throw new UnauthorizedException('A saved chat request must end with a user message.');
      const turn = await this.conversations.beginTurn(request.user.userId, body.conversationId, body.clientRequestId ?? randomUUID(), latestMessage.content);
      savedAssistantMessageId = turn.assistantMessageId;
      savedUserMessageId = turn.userMessageId;
      if (turn.status === 'completed') {
        response.status(200).setHeader('Content-Type', 'text/event-stream; charset=utf-8');
        response.setHeader('Cache-Control', 'no-cache, no-transform'); response.flushHeaders();
        await writeSse(response, { type: 'message_ids', userMessageId: savedUserMessageId, assistantMessageId: savedAssistantMessageId });
        await writeSse(response, { type: 'token', content: turn.content, delta: turn.content });
        await writeSse(response, { type: 'done' }); await writeSse(response, '[DONE]'); response.end(); return;
      }
      if (!turn.generationAllowed) throw new ConflictException('This chat request is already in progress. Reload the conversation to see its saved status.');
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
      if (savedUserMessageId && savedAssistantMessageId) await writeSse(response, { type: 'message_ids', userMessageId: savedUserMessageId, assistantMessageId: savedAssistantMessageId });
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
          if (file) file.status = workflowEvent.status === 'error' ? 'stopped' : 'complete';
        }
        if (workflowEvent.type === 'summary_delta') summary += workflowEvent.delta;
        if (event && typeof event === 'object' && 'type' in event && event.type === 'complete' && body.conversationId && request.user?.userId && savedAssistantMessageId) {
          workflowCompleted = true;
          const finalSummary = (summary.trim() || 'Project files have been generated.').slice(0, 200_000);
          await this.conversations.finishMessage(request.user.userId, body.conversationId, savedAssistantMessageId, finalSummary, [{ version: 1, id: `${body.clientRequestId ?? savedAssistantMessageId}:workspace`, type: 'CODE', data: { workspaceMessageId: savedAssistantMessageId } }]);
          const completedFiles = [...files.values()];
          if (completedFiles.length) await this.conversations.saveWorkspaces(request.user.userId, body.conversationId, [{ messageId: savedAssistantMessageId, content: finalSummary, workspace: { files: completedFiles, status: 'complete', stage: 'All file agents finished' } }]);
        }
        if (workflowEvent.type === 'complete') workflowCompleted = true;
        await writeSse(response, event);
      }
      if (!workflowCompleted) throw new Error('Project generation ended before all files were complete.');
      if (!response.destroyed) await writeSse(response, '[DONE]');
    } catch (error) {
      if (body.conversationId && request.user?.userId && savedAssistantMessageId) {
        await this.conversations.finishMessage(request.user.userId, body.conversationId, savedAssistantMessageId, 'Project generation was interrupted. Generated files available so far are saved with this conversation.', [], 'interrupted').catch(() => undefined);
        const partialFiles = [...files.values()].map((file) => ({ ...file, status: file.status === 'complete' ? 'complete' as const : 'stopped' as const }));
        if (partialFiles.length) await this.conversations.saveWorkspaces(request.user.userId, body.conversationId, [{ messageId: savedAssistantMessageId, content: 'Project generation was interrupted. Generated files available so far are saved with this conversation.', workspace: { files: partialFiles, status: 'stopped', stage } }]).catch(() => undefined);
      }
      if (!response.destroyed) await writeSseError(response, error);
    } finally { response.end(); }
  }

  @Post()
  @UseGuards(OptionalAuthGuard, DeveloperChatGuard)
  async complete(@Body() body: ChatRequestDto, @Req() request: Request, @Res() response: Response) {
    let savedUserMessageId: string | undefined;
    let savedAssistantMessageId: string | undefined;
    let baseReply = body.resumeContent ?? '';
    if (body.conversationId) {
      if (!request.user?.userId) throw new UnauthorizedException('Sign in to use a saved conversation.');
      const latestMessage = body.messages.at(-1);
      if (!latestMessage || latestMessage.role !== 'user') throw new UnauthorizedException('A saved chat request must end with a user message.');
      if (body.resumeContent !== undefined) {
        const interruptedMessageId = await this.conversations.findInterruptedAssistantMessage(request.user.userId, body.conversationId, body.resumeContent);
        if (!interruptedMessageId) throw new NotFoundException('The interrupted assistant response could not be found.');
        savedAssistantMessageId = interruptedMessageId;
      } else {
        const turn = await this.conversations.beginTurn(request.user.userId, body.conversationId, body.clientRequestId ?? randomUUID(), latestMessage.content);
        savedUserMessageId = turn.userMessageId;
        savedAssistantMessageId = turn.assistantMessageId;
        if (turn.status === 'completed') {
          response.status(200); response.setHeader('Content-Type', 'text/event-stream; charset=utf-8'); response.setHeader('Cache-Control', 'no-cache, no-transform'); response.flushHeaders();
          await writeSse(response, { type: 'message_ids', userMessageId: turn.userMessageId, assistantMessageId: turn.assistantMessageId });
          await writeSse(response, { type: 'content_blocks', blocks: turn.contentBlocks ?? [] });
          if (turn.content) await writeSse(response, { type: 'token', content: turn.content, delta: turn.content });
          await writeSse(response, { type: 'done' }); await writeSse(response, '[DONE]'); response.end(); return;
        }
        if (!turn.generationAllowed) throw new ConflictException('This chat request is already in progress. Reload the conversation to see its saved status.');
      }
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

    let assistantReply = '';
    const contentBlocks: PersistedContentBlock[] = [];
    const toolCalls: Array<Record<string, unknown>> = [];
    const toolResults: Array<Record<string, unknown>> = [];
    const sourceList = [...(body.researchContext ?? []), ...(body.webSearchContext ?? [])];
    for (const [index, source] of sourceList.entries()) contentBlocks.push({ version: 1, id: `${body.clientRequestId ?? savedAssistantMessageId ?? 'response'}:citation:${index}`, type: 'CITATION', data: { title: source.title, url: source.url, description: 'description' in source ? source.description : source.content.slice(0, 1_000), age: source.age ?? null } });
    try {
      if (savedUserMessageId && savedAssistantMessageId) await writeSse(response, { type: 'message_ids', userMessageId: savedUserMessageId, assistantMessageId: savedAssistantMessageId });
      await writeSse(response, { type: 'activity', status: 'understanding' });
      const stream = await this.chatService.openStream(body, abortController.signal, (status) => {
        if (!response.destroyed && !abortController.signal.aborted) void writeSse(response, { type: 'activity', status }).catch(() => abortController.abort());
      }, (event) => {
        if (!response.destroyed && !abortController.signal.aborted) void writeSse(response, event).catch(() => abortController.abort());
      }, { userId: request.user?.userId, messageId: savedUserMessageId }, (event) => {
        if (event.type === 'image_results') contentBlocks.push({ version: 1, id: `${body.clientRequestId ?? savedAssistantMessageId ?? 'response'}:image-gallery`, type: 'IMAGE_GALLERY', data: { items: event.results } });
        if (event.type === 'sources') for (const [index, source] of event.results.entries()) contentBlocks.push({ version: 1, id: `${body.clientRequestId ?? savedAssistantMessageId ?? 'response'}:source:${index}`, type: 'CITATION', data: { title: source.title, url: source.url, description: source.description ?? source.content?.slice(0, 1_000) ?? '', age: source.age ?? null } });
        if (event.type === 'browser_task') contentBlocks.push({ version: 1, id: `${body.clientRequestId ?? savedAssistantMessageId ?? 'response'}:browser-task`, type: 'BROWSER_RESULT', data: { task: event.task } });
        if (event.type === 'tool_result') {
          toolCalls.push({ id: event.callId, name: event.name, input: event.input });
          toolResults.push({ id: event.callId, name: event.name, output: event.output });
          contentBlocks.push({ version: 1, id: `${body.clientRequestId ?? savedAssistantMessageId ?? 'response'}:tool:${toolResults.length}`, type: 'TOOL_RESULT', data: { callId: event.callId, name: event.name, input: event.input, output: event.output } });
        }
        if (!response.destroyed && !abortController.signal.aborted) void writeSse(response, event).catch(() => abortController.abort());
      });
      let generated = false;
      let lastCheckpointLength = 0;
      for await (const delta of stream) {
        if (response.destroyed || abortController.signal.aborted) break;
        if (!generated) {
          generated = true;
          await writeSse(response, { type: 'status', status: 'generating' });
        }
        assistantReply += delta;
        if (body.conversationId && request.user?.userId && savedAssistantMessageId && assistantReply.length - lastCheckpointLength >= 1024) {
          await this.conversations.updateAssistantMessage(request.user.userId, body.conversationId, savedAssistantMessageId, `${`${baseReply}${assistantReply}`.slice(0, 200_000)}${INTERRUPTED_RESPONSE_MARKER}`);
          lastCheckpointLength = assistantReply.length;
        }
        await writeSse(response, { type: 'token', content: delta, delta });
      }
      if (response.destroyed || abortController.signal.aborted) {
        if (body.conversationId && request.user?.userId && savedAssistantMessageId) {
          await this.conversations.finishMessage(request.user.userId, body.conversationId, savedAssistantMessageId, `${`${baseReply}${assistantReply}`.slice(0, 200_000)}${INTERRUPTED_RESPONSE_MARKER}`, contentBlocks, 'interrupted', toolCalls, toolResults).catch(() => undefined);
        }
        return;
      }
      if (!assistantReply.trim()) throw new Error('The chat service returned an empty response.');
      let persisted: { contentBlocks: PersistedContentBlock[] } | undefined;
      if (body.conversationId && request.user?.userId && savedAssistantMessageId && assistantReply.trim()) {
        persisted = await this.conversations.finishMessage(request.user.userId, body.conversationId, savedAssistantMessageId, `${baseReply}${assistantReply}`.slice(0, 200_000), contentBlocks, 'completed', toolCalls, toolResults);
      }
      if (!response.destroyed) {
        if (persisted) await writeSse(response, { type: 'content_blocks', blocks: persisted.contentBlocks });
        await writeSse(response, { type: 'done' });
        await writeSse(response, '[DONE]');
      }
    } catch (error) {
      if (body.conversationId && request.user?.userId && savedAssistantMessageId) await this.conversations.finishMessage(request.user.userId, body.conversationId, savedAssistantMessageId, `${`${baseReply}${assistantReply}`.slice(0, 200_000)}${assistantReply ? INTERRUPTED_RESPONSE_MARKER : ''}`, contentBlocks, abortController.signal.aborted ? 'interrupted' : 'error', toolCalls, toolResults).catch(() => undefined);
      if (!response.destroyed && !abortController.signal.aborted) {
        await writeSseError(response, error);
      }
    } finally {
      response.end();
    }
  }
}
