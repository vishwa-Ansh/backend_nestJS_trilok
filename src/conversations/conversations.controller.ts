import { Body, Controller, Delete, Get, Param, Patch, Post, Query, Req, Res, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { AuthGuard } from '../auth/auth.guard.js';
import { ConversationIdentityService } from './conversation-identity.service.js';
import { ConversationsService } from './conversations.service.js';
import { AppendConversationMessageDto, CreateConversationDto, MoveConversationProjectDto, UpdateConversationDto, UpdateConversationMessageDto, UpdateConversationWorkspacesDto } from './conversation.dto.js';

@Controller('conversations')
export class ConversationsController {
  constructor(private readonly conversations: ConversationsService, private readonly identity: ConversationIdentityService) {}

  @Get('session')
  getSession(@Req() request: Request, @Res({ passthrough: true }) response: Response) {
    return this.identity.resolve(request, response);
  }

  @UseGuards(AuthGuard)
  @Get('search')
  search(@Req() request: Request, @Query('q') query = '') {
    return this.conversations.search(request.user.userId, query);
  }

  @UseGuards(AuthGuard)
  @Get()
  list(@Req() request: Request) {
    return this.conversations.list(request.user.userId);
  }

  @UseGuards(AuthGuard)
  @Post()
  create(@Req() request: Request, @Body() body: CreateConversationDto) {
    return this.conversations.create(request.user.userId, body.title, body.messages, body.projectId);
  }

  @UseGuards(AuthGuard)
  @Patch(':id/project')
  moveProject(@Req() request: Request, @Param('id') id: string, @Body() body: MoveConversationProjectDto) {
    return this.conversations.moveToProject(request.user.userId, id, body.projectId ?? null);
  }

  @UseGuards(AuthGuard)
  @Get(':id/workspaces')
  getWorkspaces(@Req() request: Request, @Param('id') id: string) {
    return this.conversations.getWorkspaces(request.user.userId, id);
  }

  @UseGuards(AuthGuard)
  @Post(':id/workspaces')
  saveWorkspaces(@Req() request: Request, @Param('id') id: string, @Body() body: UpdateConversationWorkspacesDto) {
    return this.conversations.saveWorkspaces(request.user.userId, id, body.workspaces);
  }

  @UseGuards(AuthGuard)
  @Get(':id/messages')
  getMessages(@Req() request: Request, @Param('id') id: string) {
    return this.conversations.get(request.user.userId, id);
  }

  @UseGuards(AuthGuard)
  @Get(':id')
  get(@Req() request: Request, @Param('id') id: string) {
    return this.conversations.get(request.user.userId, id);
  }

  @UseGuards(AuthGuard)
  @Post(':id/messages')
  appendMessage(@Req() request: Request, @Param('id') id: string, @Body() body: AppendConversationMessageDto) {
    return this.conversations.appendMessage(request.user.userId, id, body);
  }

  @UseGuards(AuthGuard)
  @Patch(':id/messages/:messageId')
  updateAssistantMessage(@Req() request: Request, @Param('id') id: string, @Param('messageId') messageId: string, @Body() body: UpdateConversationMessageDto) {
    return this.conversations.updateAssistantMessage(request.user.userId, id, messageId, body.content);
  }

  @UseGuards(AuthGuard)
  @Patch(':id')
  rename(@Req() request: Request, @Param('id') id: string, @Body() body: UpdateConversationDto) {
    return this.conversations.rename(request.user.userId, id, body.title);
  }

  @UseGuards(AuthGuard)
  @Delete(':id')
  remove(@Req() request: Request, @Param('id') id: string) {
    return this.conversations.remove(request.user.userId, id);
  }
}
