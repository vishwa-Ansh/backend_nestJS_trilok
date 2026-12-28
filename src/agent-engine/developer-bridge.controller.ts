import { BadRequestException, Body, Controller, Delete, Get, HttpException, HttpStatus, Param, Patch, Post, Req, UseGuards } from '@nestjs/common';
import { Allow, ArrayMaxSize, IsArray, IsBoolean, IsIn, IsInt, IsOptional, IsString, IsUrl, Max, MaxLength, Min, MinLength, ValidateNested } from 'class-validator';
import { Type } from 'class-transformer';
import type { Request } from 'express';
import { AuthGuard } from '../auth/auth.guard.js';
import { DeveloperBridgeService } from './developer-bridge.service.js';
import { DeveloperAccessGuard, DeveloperModeGuard } from './developer-access.guard.js';
import { BrowserTaskService } from './browser-task.service.js';

class ExchangePairingDto {
  @IsString()
  @MinLength(40)
  @MaxLength(100)
  pairingToken!: string;
}

class BrowserPairingStartDto {
  @IsString() @MinLength(40) @MaxLength(128) pollSecret!: string;
  @IsString() @MinLength(43) @MaxLength(64) pkceChallenge!: string;
  @IsString() @MaxLength(300) redirectUri!: string;
}

class BrowserPairingIdDto {
  @IsString() @MinLength(20) @MaxLength(64) requestId!: string;
}

class BrowserPairingPollDto extends BrowserPairingIdDto {
  @IsString() @MinLength(40) @MaxLength(128) pollSecret!: string;
}

class BrowserPairingExchangeDto extends BrowserPairingPollDto {
  @IsString() @MinLength(40) @MaxLength(128) code!: string;
  @IsString() @MinLength(43) @MaxLength(128) verifier!: string;
}

class BrowserContextPageDto {
  @IsString() @MaxLength(200) tabId!: string;
  @IsString() @MaxLength(300) title!: string;
  @IsUrl({ protocols: ['http', 'https'], require_protocol: true }) @MaxLength(2048) url!: string;
  @IsOptional() @IsUrl({ protocols: ['http', 'https'], require_protocol: true }) @MaxLength(2048) faviconUrl?: string;
  @IsOptional() @IsString() @MaxLength(200) lastUpdatedAt?: string;
  @IsString() @MaxLength(12_000) text!: string;
  @IsOptional() @IsString() @MaxLength(400) selectedText?: string;
  @IsOptional() @IsArray() @ArrayMaxSize(40) @IsString({ each: true }) @MaxLength(2048, { each: true }) links?: string[];
  @IsOptional() @IsArray() @ArrayMaxSize(30) @IsString({ each: true }) @MaxLength(300, { each: true }) headings?: string[];
  @IsOptional() @IsArray() @ArrayMaxSize(10) @IsString({ each: true }) @MaxLength(2000, { each: true }) tables?: string[];
  @IsOptional() @IsArray() @ArrayMaxSize(8) @IsString({ each: true }) @MaxLength(3000, { each: true }) codeSnippets?: string[];
  @IsOptional() @IsString() @MaxLength(500) metaDescription?: string;
  @IsOptional() @IsIn(['ready', 'loading', 'permission_unavailable', 'unsupported']) permissionStatus?: 'ready' | 'loading' | 'permission_unavailable' | 'unsupported';
}

class BrowserContextDto {
  @IsArray() @ArrayMaxSize(8) @ValidateNested({ each: true }) @Type(() => BrowserContextPageDto)
  pages!: BrowserContextPageDto[];
  @IsOptional() @IsString() @MinLength(20) @MaxLength(64) shareId?: string;
  @IsOptional() @IsString() @MaxLength(200) activeTabId?: string;
}

class BrowserContextUpdateDto {
  @IsOptional() @IsString() @MaxLength(200) activeTabId?: string;
  @IsOptional() @IsString() @MaxLength(200) removeTabId?: string;
}

class BrowserTaskCreateDto {
  @IsString() @MinLength(1) @MaxLength(1000) objective!: string;
  @IsArray() @ArrayMaxSize(12) @Allow() actions!: unknown[];
}

class BrowserTaskResultDto {
  @IsString() @MaxLength(100) browserSessionId!: string;
  @IsInt() @Min(0) @Max(11) stepIndex!: number;
  @IsOptional() @Allow() result?: unknown;
  @IsOptional() @IsString() @MaxLength(1000) error?: string;
}

class BrowserTaskApprovalDto {
  @IsInt() @Min(0) @Max(11) stepIndex!: number;
  @IsBoolean() approved!: boolean;
}

@Controller('developer/bridge')
export class DeveloperBridgeController {
  private readonly pairingStarts = new Map<string, { start: number; count: number }>();
  constructor(private readonly bridge: DeveloperBridgeService, private readonly browserTasks: BrowserTaskService) {}

  @Post('pair')
  @UseGuards(AuthGuard, DeveloperModeGuard)
  createPairing(@Req() request: Request) {
    return this.bridge.createPairing(request.user!.userId);
  }

  @Post('exchange')
  exchangePairing(@Body() body: ExchangePairingDto) {
    return this.bridge.exchangePairing(body.pairingToken);
  }

  @Post('browser/pairing/start')
  startBrowserPairing(@Req() request: Request, @Body() body: BrowserPairingStartDto) {
    if (request.headers.origin !== 'chrome-extension://ekmncepmhacnghlpeehkhgplpannppbh') throw new BadRequestException('Untrusted extension origin.');
    const key = request.ip || 'unknown';
    const now = Date.now();
    const current = this.pairingStarts.get(key);
    if (current && current.start > now - 60_000 && current.count >= 10) throw new HttpException('Too many browser pairing attempts. Wait a minute and try again.', HttpStatus.TOO_MANY_REQUESTS);
    this.pairingStarts.set(key, current && current.start > now - 60_000 ? { start: current.start, count: current.count + 1 } : { start: now, count: 1 });
    if (body.redirectUri !== 'https://ekmncepmhacnghlpeehkhgplpannppbh.chromiumapp.org/') throw new BadRequestException('Untrusted extension callback.');
    return this.bridge.startBrowserPairing(body.pollSecret, body.pkceChallenge, body.redirectUri);
  }

  @Post('browser/pairing/status')
  getBrowserPairingStatus(@Body() body: BrowserPairingPollDto) {
    return this.bridge.browserPairingStatus(body.requestId, body.pollSecret);
  }

  @Post('browser/pairing/approve')
  @UseGuards(AuthGuard)
  approveBrowserPairing(@Req() request: Request, @Body() body: BrowserPairingIdDto) {
    const trustedOrigins = (process.env.WEB_ORIGINS ?? process.env.WEB_ORIGIN ?? 'http://localhost:3000').split(',').map((origin) => origin.trim());
    if (!request.headers.origin || !trustedOrigins.includes(request.headers.origin)) throw new BadRequestException('Untrusted approval origin.');
    return this.bridge.approveBrowserPairing(body.requestId, request.user!.userId);
  }

  @Post('browser/pairing/exchange')
  exchangeBrowserPairing(@Body() body: BrowserPairingExchangeDto) {
    return this.bridge.exchangeBrowserPairing(body.requestId, body.pollSecret, body.code, body.verifier);
  }

  @Get('browser-status')
  @UseGuards(DeveloperAccessGuard)
  getBrowserStatus(@Req() request: Request) {
    return this.bridge.browserStatus(request.user!.userId);
  }

  @Delete('browser/sessions')
  @UseGuards(AuthGuard)
  disconnectAllBrowsers(@Req() request: Request) {
    return this.bridge.revokeBrowserSessionsForUser(request.user!.userId);
  }

  @Post('browser/heartbeat')
  @UseGuards(DeveloperAccessGuard)
  heartbeat(@Req() request: Request) {
    const token = request.headers.authorization?.startsWith('Bearer ') ? request.headers.authorization.slice(7).trim() : '';
    return this.bridge.heartbeat(token, request.user!.userId);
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

  @Patch('browser-context')
  @UseGuards(DeveloperAccessGuard)
  updateBrowserContext(@Req() request: Request, @Body() body: BrowserContextUpdateDto) {
    if (!body.activeTabId && !body.removeTabId) throw new BadRequestException('Choose an active tab or a tab to remove.');
    return this.bridge.updateBrowserContext(request.user!.userId, body.activeTabId, body.removeTabId);
  }

  @Post('browser-context')
  @UseGuards(DeveloperAccessGuard)
  storeBrowserContext(@Req() request: Request, @Body() body: BrowserContextDto) {
    const token = request.headers.authorization?.startsWith('Bearer ') ? request.headers.authorization.slice(7).trim() : '';
    return this.bridge.storeBrowserContext(token, request.user!.userId, body.pages, body.shareId, body.activeTabId);
  }

  @Post('browser/tasks')
  @UseGuards(DeveloperAccessGuard)
  createBrowserTask(@Req() request: Request, @Body() body: BrowserTaskCreateDto) {
    return this.browserTasks.create(request.user!.userId, body.objective, body.actions);
  }

  @Get('browser/tasks/next')
  @UseGuards(DeveloperAccessGuard)
  async claimBrowserTask(@Req() request: Request) {
    return this.browserTasks.claimNext(request.user!.userId, await this.requireBrowserSessionId(request));
  }

  @Post('browser/tasks/:taskId/result')
  @UseGuards(DeveloperAccessGuard)
  async reportBrowserTaskResult(@Req() request: Request, @Param('taskId') taskId: string, @Body() body: BrowserTaskResultDto) {
    if (!Number.isSafeInteger(body.stepIndex) || body.stepIndex < 0) throw new BadRequestException('Browser task step index is invalid.');
    const sessionId = await this.requireBrowserSessionId(request);
    if (body.browserSessionId !== sessionId) throw new BadRequestException('Browser task session does not match this extension connection.');
    return this.browserTasks.report(request.user!.userId, sessionId, taskId, body.stepIndex, body.result, body.error);
  }

  @Get('browser/tasks/:taskId')
  @UseGuards(DeveloperAccessGuard)
  getBrowserTask(@Req() request: Request, @Param('taskId') taskId: string) {
    return this.browserTasks.get(taskId, request.user!.userId);
  }

  @Post('browser/tasks/:taskId/cancel')
  @UseGuards(DeveloperAccessGuard)
  cancelBrowserTask(@Req() request: Request, @Param('taskId') taskId: string) {
    return this.browserTasks.cancel(taskId, request.user!.userId);
  }

  @Post('browser/tasks/:taskId/approval')
  @UseGuards(DeveloperAccessGuard)
  approveBrowserTask(@Req() request: Request, @Param('taskId') taskId: string, @Body() body: BrowserTaskApprovalDto) {
    return this.browserTasks.approve(request.user!.userId, taskId, body.stepIndex, body.approved);
  }

  @Post('extension-logout')
  @UseGuards(DeveloperAccessGuard)
  revokeExtensionSession(@Req() request: Request) {
    const token = request.headers.authorization?.startsWith('Bearer ') ? request.headers.authorization.slice(7).trim() : '';
    return this.bridge.revokeSession(token, request.user!.userId).then(() => ({ connected: false }));
  }

  private async requireBrowserSessionId(request: Request) {
    const token = request.headers.authorization?.startsWith('Bearer ') ? request.headers.authorization.slice(7).trim() : '';
    if (!token) throw new BadRequestException('A connected browser extension session is required to execute browser tasks.');
    return this.bridge.browserSessionFingerprint(token, request.user!.userId);
  }
}
