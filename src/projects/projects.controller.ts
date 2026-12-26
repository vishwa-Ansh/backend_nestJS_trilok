import { Body, Controller, Delete, Get, Param, Patch, Post, Req, Res, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { OptionalAuthGuard } from '../auth/optional-auth.guard.js';
import { ConversationIdentityService } from '../conversations/conversation-identity.service.js';
import { ProjectDocumentDto, ProjectDto } from './projects.dto.js';
import { ProjectsService, type ProjectOwner } from './projects.service.js';

@Controller('projects')
@UseGuards(OptionalAuthGuard)
export class ProjectsController {
  constructor(private readonly projects: ProjectsService, private readonly identity: ConversationIdentityService) {}

  @Get()
  list(@Req() request: Request, @Res({ passthrough: true }) response: Response) {
    return this.projects.list(this.owner(request, response));
  }

  @Post()
  create(@Req() request: Request, @Res({ passthrough: true }) response: Response, @Body() body: ProjectDto) {
    return this.projects.create(this.owner(request, response), body);
  }

  @Get(':id')
  get(@Req() request: Request, @Res({ passthrough: true }) response: Response, @Param('id') id: string) {
    return this.projects.get(this.owner(request, response), id);
  }

  @Get(':id/conversations')
  listConversations(@Req() request: Request, @Res({ passthrough: true }) response: Response, @Param('id') id: string) {
    return this.projects.listConversations(this.owner(request, response), id);
  }

  @Patch(':id')
  update(@Req() request: Request, @Res({ passthrough: true }) response: Response, @Param('id') id: string, @Body() body: ProjectDto) {
    return this.projects.update(this.owner(request, response), id, body);
  }

  @Delete(':id')
  remove(@Req() request: Request, @Res({ passthrough: true }) response: Response, @Param('id') id: string) {
    return this.projects.remove(this.owner(request, response), id);
  }

  @Post(':id/documents')
  addDocument(@Req() request: Request, @Res({ passthrough: true }) response: Response, @Param('id') id: string, @Body() body: ProjectDocumentDto) {
    return this.projects.addDocument(this.owner(request, response), id, body);
  }

  @Delete(':id/documents/:documentId')
  removeDocument(@Req() request: Request, @Res({ passthrough: true }) response: Response, @Param('id') id: string, @Param('documentId') documentId: string) {
    return this.projects.removeDocument(this.owner(request, response), id, documentId);
  }

  private owner(request: Request, response: Response): ProjectOwner {
    if (request.user?.userId) return { userId: request.user.userId };
    const identity = this.identity.resolve(request, response);
    if (identity.type !== 'guest') throw new Error('Guest project identity could not be resolved.');
    return { guestId: identity.guestId };
  }
}
