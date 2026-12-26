import { Module } from '@nestjs/common';
import { SearchModule } from '../search/search.module.js';
import { DeveloperApprovalsService } from './developer-approvals.service.js';
import { DeveloperController } from './developer.controller.js';
import { DeveloperExecutionService } from './developer-execution.service.js';
import { DeveloperOrchestratorService } from './developer-orchestrator.service.js';
import { DeveloperTaskHistoryService } from './developer-task-history.service.js';
import { RepositoryToolsService } from './repository-tools.service.js';

@Module({
  imports: [SearchModule],
  controllers: [DeveloperController],
  providers: [DeveloperApprovalsService, DeveloperExecutionService, DeveloperOrchestratorService, DeveloperTaskHistoryService, RepositoryToolsService],
  exports: [DeveloperApprovalsService, DeveloperOrchestratorService, RepositoryToolsService],
})
export class AgentEngineModule {}
