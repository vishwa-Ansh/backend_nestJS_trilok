import { BadRequestException, Body, Controller, Get, NotFoundException, Post, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { DeveloperApprovalsService } from './developer-approvals.service.js';
import { DeveloperApprovalDto, DeveloperWorkspaceDto } from './developer.dto.js';
import { RepositoryToolsService } from './repository-tools.service.js';

@Controller('developer')
export class DeveloperController {
  constructor(private readonly approvals: DeveloperApprovalsService, private readonly repository: RepositoryToolsService) {}

  @Get('context')
  getProjectContext() {
    return this.repository.context();
  }

  @Post('workspace')
  selectWorkspace(@Body() body: DeveloperWorkspaceDto, @Req() request: Request) {
    const address = request.socket.remoteAddress?.toLowerCase() ?? '';
    if (address !== '127.0.0.1' && address !== '::1' && address !== '::ffff:127.0.0.1') {
      throw new BadRequestException('VS Code workspace registration is only available from the local machine.');
    }
    return this.repository.selectWorkspaceRoot(body.path);
  }

  @Get('changes')
  getRecentChanges(@Query('sessionId') sessionId?: string) {
    return { changes: sessionId && sessionId.length <= 80 ? this.repository.recentChanges(sessionId) : [] };
  }

  @Post('approval')
  resolveApproval(@Body() body: DeveloperApprovalDto) {
    if (!this.approvals.resolve(body.requestId, body.approved)) throw new NotFoundException('This Developer Mode approval is no longer pending.');
    return { accepted: true };
  }
}
