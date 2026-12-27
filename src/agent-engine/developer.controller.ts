import { BadRequestException, Body, Controller, Get, NotFoundException, Param, Post, Query, Req, UseGuards, UnauthorizedException } from '@nestjs/common';
import type { Request } from 'express';
import { DeveloperAccessGuard } from './developer-access.guard.js';
import { DeveloperApprovalsService } from './developer-approvals.service.js';
import { DeveloperApprovalDto, DeveloperProjectImportDto, DeveloperUndoChangeDto, DeveloperUndoTaskDto, DeveloperWorkspaceDto } from './developer.dto.js';
import { RepositoryToolsService } from './repository-tools.service.js';
import { DeveloperTaskHistoryService } from './developer-task-history.service.js';

@Controller('developer')
@UseGuards(DeveloperAccessGuard)
export class DeveloperController {
  constructor(private readonly approvals: DeveloperApprovalsService, private readonly repository: RepositoryToolsService, private readonly history: DeveloperTaskHistoryService) {}

  @Get('tasks/:taskId/events')
  getTaskEvents(@Param('taskId') taskId: string, @Query('sessionId') sessionId: string, @Query('workspaceId') workspaceId: string | undefined, @Query('afterSequence') afterSequence: string | undefined, @Query('limit') limit: string | undefined, @Req() request: Request) {
    const after = Number(afterSequence ?? 0);
    const pageSize = Number(limit ?? 300);
    if (!sessionId || sessionId.length > 80 || !Number.isSafeInteger(after) || after < 0 || !Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 300) throw new NotFoundException('Developer task history is not available for this session.');
    return this.history.getEvents(taskId, sessionId, workspaceId, after, request.user?.userId, pageSize);
  }

  @Get('conversations/:conversationId/tasks')
  listConversationTasks(@Param('conversationId') conversationId: string, @Req() request: Request) {
    if (!request.user?.userId || !/^[1-9]\d{0,9}$/.test(conversationId)) throw new UnauthorizedException('Sign in to restore saved Developer activity.');
    return this.history.listConversationTasks(conversationId, request.user.userId);
  }

  @Get('context')
  getProjectContext(@Query('sessionId') sessionId: string | undefined, @Req() request: Request) {
    if (!sessionId) throw new BadRequestException('Connect a VS Code workspace first.');
    return this.repository.withWorkspace(sessionId, () => this.repository.context(), request.user!.userId);
  }

  @Post('workspace')
  selectWorkspace(@Body() body: DeveloperWorkspaceDto, @Req() request: Request) {
    const address = request.socket.remoteAddress?.toLowerCase() ?? '';
    if (address !== '127.0.0.1' && address !== '::1' && address !== '::ffff:127.0.0.1') {
      throw new BadRequestException('VS Code workspace registration is only available from the local machine.');
    }
    return this.repository.selectWorkspaceRoot(body.path, body.sessionId, body.connectionRequestId, request.user!.userId);
  }

  @Get('workspaces')
  listConnectedWorkspaces(@Query('requestId') requestId: string | undefined, @Req() request: Request) {
    this.assertLocal(request);
    if (requestId) {
      const workspace = this.repository.workspaceForConnectionRequest(requestId, request.user!.userId);
      return { workspaces: workspace ? [workspace] : [] };
    }
    return { workspaces: this.repository.listConnectedWorkspaces(request.user!.userId) };
  }

  @Post('workspaces/:sessionId/import')
  importGeneratedProject(@Param('sessionId') sessionId: string, @Body() body: DeveloperProjectImportDto, @Req() request: Request) {
    this.assertLocal(request);
    return this.repository.importGeneratedProject(sessionId, body, request.user!.userId);
  }

  @Get('changes')
  getRecentChanges(@Query('sessionId') sessionId: string | undefined, @Query('workspaceId') workspaceId: string | undefined, @Req() request: Request) {
    this.assertLocal(request);
    if (!workspaceId) throw new BadRequestException('Connect a VS Code workspace first.');
    return this.repository.withWorkspace(workspaceId, async () => ({ changes: sessionId && sessionId.length <= 80 ? this.repository.recentChanges(sessionId) : [] }), request.user!.userId);
  }

  @Get('changes/:changeId')
  async getChangeDetails(@Param('changeId') changeId: string, @Query('sessionId') sessionId: string | undefined, @Query('workspaceId') workspaceId: string | undefined, @Query('taskId') taskId: string | undefined, @Req() request: Request) {
    this.assertLocal(request);
    if (!sessionId || sessionId.length > 80 || !taskId || !workspaceId) throw new NotFoundException('This Developer session is not available.');
    await this.history.assertAccess(taskId, sessionId, workspaceId, request.user?.userId);
    return this.repository.withWorkspace(workspaceId, async () => this.repository.changeDetails(changeId, sessionId), request.user!.userId);
  }

  @Post('changes/undo')
  async undoChange(@Body() body: DeveloperUndoChangeDto, @Req() request: Request) {
    this.assertLocal(request);
    if (!body.workspaceId) throw new BadRequestException('Connect a VS Code workspace first.');
    if (body.taskId) await this.history.assertAccess(body.taskId, body.sessionId, body.workspaceId, request.user?.userId);
    return this.repository.withWorkspace(body.workspaceId, async () => {
      const result = await this.repository.undoChange({ changeId: body.changeId }, async () => true, body.sessionId);
      const event = body.taskId && body.taskId === body.sessionId && result.ok
        ? await this.history.record(body.taskId, 'file.undone', { changeId: body.changeId, filePath: result.result && typeof result.result === 'object' ? (result.result as { path?: unknown }).path : undefined })
        : undefined;
      return { ...result, event };
    }, request.user!.userId);
  }

  @Post('changes/undo-task')
  async undoTask(@Body() body: DeveloperUndoTaskDto, @Req() request: Request) {
    this.assertLocal(request);
    if (!body.workspaceId) throw new BadRequestException('Connect a VS Code workspace first.');
    await this.history.assertAccess(body.taskId, body.sessionId, body.workspaceId, request.user?.userId);
    return this.repository.withWorkspace(body.workspaceId, async () => {
      const result = await this.repository.undoTask(body.changeIds, async () => true, body.sessionId);
      const event = body.taskId === body.sessionId && result.ok
        ? await this.history.record(body.taskId, 'task.changes_undone', { changeIds: body.changeIds })
        : undefined;
      return { ...result, event };
    }, request.user!.userId);
  }

  @Post('approval')
  resolveApproval(@Body() body: DeveloperApprovalDto, @Req() request: Request) {
    if (!this.approvals.resolve(body.requestId, body.approved, request.user!.userId)) throw new NotFoundException('This Developer Mode approval is no longer pending.');
    return { accepted: true };
  }

  private assertLocal(request: Request) {
    const address = request.socket.remoteAddress?.toLowerCase() ?? '';
    if (address !== '127.0.0.1' && address !== '::1' && address !== '::ffff:127.0.0.1') throw new BadRequestException('VS Code file changes are only available from the local machine.');
  }
}
