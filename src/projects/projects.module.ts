import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { ConversationIdentityService } from '../conversations/conversation-identity.service.js';
import { ProjectsController } from './projects.controller.js';
import { ProjectsService } from './projects.service.js';

@Module({
  imports: [AuthModule],
  controllers: [ProjectsController],
  providers: [ConversationIdentityService, ProjectsService],
  exports: [ProjectsService],
})
export class ProjectsModule {}
