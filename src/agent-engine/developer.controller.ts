import { BadRequestException, Body, Controller, Get, NotFoundException, Param, Post, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { DeveloperApprovalsService } from './developer-approvals.service.js';
import { DeveloperApprovalDto, DeveloperUndoChangeDto, DeveloperUndoTaskDto, DeveloperWorkspaceDto } from './developer.dto.js';
import { RepositoryToolsService } from './repository-tools.service.js';
import { DeveloperTaskHistoryService } from './developer-task-history.service.js';

@Controller('developer')
export class DeveloperController {
  constructor(private readonly approvals: DeveloperApprovalsService, private readonly repository: RepositoryToolsService, private readonly history: DeveloperTaskHistoryService) {}

  @Get('tasks/:taskId/events')
  getTaskEvents(@Param('taskId') taskId: string, @Query('sessionId') sessionId: string, @Query('workspaceId') workspaceId: string | undefined, @Query('afterSequence') afterSequence: string | undefined) {
    const after = Number(afterSequence ?? 0);
    if (!sessionId || sessionId.length > 80 || !Number.isSafeInteger(after) || after < 0) throw new NotFoundException('Developer task history is not available for this session.');
    return this.history.getEvents(taskId, sessionId, workspaceId, after);
  }

  @Get('context')
  getProjectContext(@Query('sessionId') sessionId?: string) {
    return this.repository.context(sessionId);
  }

  @Post('workspace')
  selectWorkspace(@Body() body: DeveloperWorkspaceDto, @Req() request: Request) {
    const address = request.socket.remoteAddress?.toLowerCase() ?? '';
    if (address !== '127.0.0.1' && address !== '::1' && address !== '::ffff:127.0.0.1') {
      throw new BadRequestException('VS Code workspace registration is only available from the local machine.');
    }
    return this.repository.selectWorkspaceRoot(body.path, body.sessionId);
  }

  @Get('changes')
  getRecentChanges(@Query('sessionId') sessionId: string | undefined, @Query('workspaceId') workspaceId: string | undefined, @Req() request: Request) {
    this.assertLocal(request);
    return this.repository.withWorkspace(workspaceId, async () => ({ changes: sessionId && sessionId.length <= 80 ? this.repository.recentChanges(sessionId) : [] }));
  }

  @Get('changes/:changeId')
  getChangeDetails(@Param('changeId') changeId: string, @Query('sessionId') sessionId: string | undefined, @Query('workspaceId') workspaceId: string | undefined, @Req() request: Request) {
    this.assertLocal(request);
    if (!sessionId || sessionId.length > 80) throw new NotFoundException('This Developer session is not available.');
    return this.repository.withWorkspace(workspaceId, async () => this.repository.changeDetails(changeId, sessionId));
  }

  @Post('changes/undo')
  undoChange(@Body() body: DeveloperUndoChangeDto, @Req() request: Request) {
    this.assertLocal(request);
    return this.repository.withWorkspace(body.workspaceId, async () => {
      const result = await this.repository.undoChange({ changeId: body.changeId }, async () => true, body.sessionId);
      const event = body.taskId && body.taskId === body.sessionId && result.ok
        ? await this.history.record(body.taskId, 'file.undone', { changeId: body.changeId, filePath: result.result && typeof result.result === 'object' ? (result.result as { path?: unknown }).path : undefined })
        : undefined;
      return { ...result, event };
    });
  }

  @Post('changes/undo-task')
  undoTask(@Body() body: DeveloperUndoTaskDto, @Req() request: Request) {
    this.assertLocal(request);
    return this.repository.withWorkspace(body.workspaceId, async () => {
      const result = await this.repository.undoTask(body.changeIds, async () => true, body.sessionId);
      const event = body.taskId && body.taskId === body.sessionId
        ? await this.history.record(body.taskId, 'task.changes_undone', { changeIds: body.changeIds })
        : undefined;
      return { ...result, event };
    });
  }

  @Post('approval')
  resolveApproval(@Body() body: DeveloperApprovalDto) {
    if (!this.approvals.resolve(body.requestId, body.approved)) throw new NotFoundException('This Developer Mode approval is no longer pending.');
    return { accepted: true };
  }

  private assertLocal(request: Request) {
    const address = request.socket.remoteAddress?.toLowerCase() ?? '';
    if (address !== '127.0.0.1' && address !== '::1' && address !== '::ffff:127.0.0.1') throw new BadRequestException('VS Code file changes are only available from the local machine.');
  }
}
