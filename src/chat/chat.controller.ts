import { Body, Controller, Get, Post } from '@nestjs/common';
import { ChatRequestDto } from './chat.dto.js';
import { ChatService } from './chat.service.js';

@Controller('chat')
export class ChatController {
  constructor(private readonly chatService: ChatService) {}

  @Get('status')
  getStatus() {
    return this.chatService.getStatus();
  }

  @Post()
  complete(@Body() body: ChatRequestDto) {
    return this.chatService.complete(body);
  }
}