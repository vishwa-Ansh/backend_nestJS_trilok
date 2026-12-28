import { Body, Controller, Get, Post, Req, UseGuards } from '@nestjs/common';
import { IsEmail, IsString, MaxLength, MinLength } from 'class-validator';
import type { Request } from 'express';
import { AuthGuard } from '../auth/auth.guard.js';
import { DeveloperBridgeService } from './developer-bridge.service.js';
import { DeveloperAccessGuard, DeveloperModeGuard } from './developer-access.guard.js';

class ExchangePairingDto {
  @IsString()
  @MinLength(40)
  @MaxLength(100)
  pairingToken!: string;
}

class ExtensionSignInDto {
  @IsEmail()
  @MaxLength(254)
  email!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(128)
  password!: string;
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

  @Post('extension-session')
  createExtensionSession(@Body() body: ExtensionSignInDto) {
    return this.bridge.createExtensionSession(body.email, body.password);
  }

  @Get('browser-status')
  @UseGuards(DeveloperAccessGuard)
  getBrowserStatus(@Req() request: Request) {
    return this.bridge.browserStatus(request.user!.userId);
  }

  @Post('extension-logout')
  @UseGuards(DeveloperAccessGuard)
  revokeExtensionSession(@Req() request: Request) {
    const token = request.headers.authorization?.startsWith('Bearer ') ? request.headers.authorization.slice(7).trim() : '';
    return this.bridge.revokeSession(token, request.user!.userId).then(() => ({ connected: false }));
  }
}
