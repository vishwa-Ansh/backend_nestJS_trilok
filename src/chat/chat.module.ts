import { Module } from '@nestjs/common';
import { ChatController } from './chat.controller.js';
import { ChatService } from './chat.service.js';
import { SearchModule } from '../search/search.module.js';
import { AgentEngineModule } from '../agent-engine/agent-engine.module.js';
import { AuthModule } from '../auth/auth.module.js';
import { ConversationsModule } from '../conversations/conversations.module.js';
import { UniversalIntelligenceRouter } from './universal-intelligence-router.service.js';

@Module({
  controllers: [ChatController],
  providers: [ChatService, UniversalIntelligenceRouter],
  imports: [SearchModule, AgentEngineModule, AuthModule, ConversationsModule],
})
export class ChatModule {}
