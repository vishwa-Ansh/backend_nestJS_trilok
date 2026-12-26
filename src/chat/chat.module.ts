import { Module } from '@nestjs/common';
import { ChatController } from './chat.controller.js';
import { ChatService } from './chat.service.js';
import { SearchModule } from '../search/search.module.js';
import { AgentEngineModule } from '../agent-engine/agent-engine.module.js';
import { AuthModule } from '../auth/auth.module.js';
import { ConversationsModule } from '../conversations/conversations.module.js';

@Module({
  controllers: [ChatController],
  providers: [ChatService],
  imports: [SearchModule, AgentEngineModule, AuthModule, ConversationsModule],
})
export class ChatModule {}
