import { Module } from '@nestjs/common';
import { ChatController } from './chat.controller.js';
import { ChatService } from './chat.service.js';
import { SearchModule } from '../search/search.module.js';

@Module({
  controllers: [ChatController],
  providers: [ChatService],
  imports: [SearchModule],
})
export class ChatModule {}
