import { Body, Controller, Post, Req, UseGuards } from '@nestjs/common';
import { IsString, MaxLength, MinLength } from 'class-validator';
import type { Request } from 'express';
import { AuthGuard } from '../auth/auth.guard.js';
import { DeveloperBridgeService } from './developer-bridge.service.js';
import { DeveloperModeGuard } from './developer-access.guard.js';

class ExchangePairingDto {
  @IsString()
  @MinLength(40)
  @MaxLength(100)
  pairingToken!: string;
}

@Controller('developer/bridge')
export class DeveloperBridgeController {
  constructor(private readonly bridge: DeveloperBridgeService) {}

  @Post('pair')
  @UseGuards(AuthGuard, DeveloperModeGuard)
  createPairing(@Req() request: Request) {
    return this.bridge.createPairing(request.user!.userId);
  }

  @Post('exchange')
  exchangePairing(@Body() body: ExchangePairingDto) {
    return this.bridge.exchangePairing(body.pairingToken);
  }
}
