import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { SearchModule } from '../search/search.module.js';
import { DeveloperApprovalsService } from './developer-approvals.service.js';
import { DeveloperController } from './developer.controller.js';
import { DeveloperBridgeController } from './developer-bridge.controller.js';
import { DeveloperBridgeService } from './developer-bridge.service.js';
import { DeveloperAccessGuard, DeveloperChatGuard, DeveloperModeGuard } from './developer-access.guard.js';
import { DeveloperExecutionService } from './developer-execution.service.js';
import { DeveloperOrchestratorService } from './developer-orchestrator.service.js';
import { DeveloperTaskHistoryService } from './developer-task-history.service.js';
import { BrowserTaskService } from './browser-task.service.js';
import { RepositoryToolsService } from './repository-tools.service.js';
import { HiveController } from './hive.controller.js';
import { HiveService } from './hive.service.js';

@Module({
  imports: [AuthModule, SearchModule],
  controllers: [DeveloperController, DeveloperBridgeController, HiveController],
  providers: [DeveloperAccessGuard, DeveloperChatGuard, DeveloperModeGuard, DeveloperBridgeService, DeveloperApprovalsService, DeveloperExecutionService, DeveloperOrchestratorService, DeveloperTaskHistoryService, BrowserTaskService, RepositoryToolsService, HiveService],
  exports: [DeveloperAccessGuard, DeveloperChatGuard, DeveloperApprovalsService, DeveloperOrchestratorService, BrowserTaskService, RepositoryToolsService, HiveService],
})
export class AgentEngineModule {}
