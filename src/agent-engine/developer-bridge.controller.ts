import { Body, Controller, Delete, Get, Post, Req, UseGuards } from '@nestjs/common';
import { ArrayMaxSize, IsArray, IsEmail, IsOptional, IsString, IsUrl, MaxLength, MinLength, ValidateNested } from 'class-validator';
import { Type } from 'class-transformer';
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

class BrowserContextPageDto {
  @IsString() @MaxLength(200) tabId!: string;
  @IsString() @MaxLength(300) title!: string;
  @IsUrl({ protocols: ['http', 'https'], require_protocol: true }) @MaxLength(2048) url!: string;
  @IsString() @MaxLength(12_000) text!: string;
  @IsOptional() @IsString() @MaxLength(400) selectedText?: string;
  @IsOptional() @IsArray() @ArrayMaxSize(40) @IsString({ each: true }) @MaxLength(2048, { each: true }) links?: string[];
  @IsOptional() @IsArray() @ArrayMaxSize(30) @IsString({ each: true }) @MaxLength(300, { each: true }) headings?: string[];
  @IsOptional() @IsArray() @ArrayMaxSize(10) @IsString({ each: true }) @MaxLength(2000, { each: true }) tables?: string[];
  @IsOptional() @IsArray() @ArrayMaxSize(8) @IsString({ each: true }) @MaxLength(3000, { each: true }) codeSnippets?: string[];
  @IsOptional() @IsString() @MaxLength(500) metaDescription?: string;
}

class BrowserContextDto {
  @IsArray() @ArrayMaxSize(8) @ValidateNested({ each: true }) @Type(() => BrowserContextPageDto)
  pages!: BrowserContextPageDto[];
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

  @Get('browser-context')
  @UseGuards(DeveloperAccessGuard)
  getBrowserContext(@Req() request: Request) {
    return this.bridge.getBrowserContext(request.user!.userId);
  }

  @Delete('browser-context')
  @UseGuards(DeveloperAccessGuard)
  clearBrowserContext(@Req() request: Request) {
    return this.bridge.clearBrowserContext(request.user!.userId);
  }

  @Post('browser-context')
  @UseGuards(DeveloperAccessGuard)
  storeBrowserContext(@Req() request: Request, @Body() body: BrowserContextDto) {
    const token = request.headers.authorization?.startsWith('Bearer ') ? request.headers.authorization.slice(7).trim() : '';
    return this.bridge.storeBrowserContext(token, request.user!.userId, body.pages as unknown as Array<Record<string, unknown>>);
  }

  @Post('extension-logout')
  @UseGuards(DeveloperAccessGuard)
  revokeExtensionSession(@Req() request: Request) {
    const token = request.headers.authorization?.startsWith('Bearer ') ? request.headers.authorization.slice(7).trim() : '';
    return this.bridge.revokeSession(token, request.user!.userId).then(() => ({ connected: false }));
  }
}
