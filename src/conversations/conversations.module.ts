import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { ConversationsController } from './conversations.controller.js';
import { ConversationIdentityService } from './conversation-identity.service.js';
import { ConversationsService } from './conversations.service.js';
import { ProjectsModule } from '../projects/projects.module.js';

@Module({
  imports: [AuthModule, ProjectsModule],
  controllers: [ConversationsController],
  providers: [ConversationIdentityService, ConversationsService],
  exports: [ConversationsService],
})
export class ConversationsModule {}
