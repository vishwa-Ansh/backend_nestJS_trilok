import { Body, Controller, Get, Param, Patch, Post, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { DeveloperAccessGuard } from './developer-access.guard.js';
import { HiveService } from './hive.service.js';
import { UpdateHiveConfigDto } from './hive.dto.js';
import { IsArray, IsIn, IsOptional, IsString, MaxLength } from 'class-validator';
import type { HiveAgentStatus } from './hive.types.js';

class CreateHiveAgentDto {
  @IsString() @MaxLength(80) name!: string;
  @IsIn(['SUPERVISOR', 'WORKER']) role!: 'SUPERVISOR' | 'WORKER';
  @IsString() @MaxLength(500) description!: string;
  @IsOptional() @IsArray() @IsString({ each: true }) capabilities?: string[];
  @IsOptional() @IsString() parentId?: string;
}
class HiveAgentActionDto { @IsIn(['INITIALIZING', 'ACTIVE', 'BUSY', 'IDLE', 'EVALUATING', 'PROMOTED', 'DEMOTED', 'FAILED', 'SUSPENDED', 'ARCHIVED']) status!: Exclude<HiveAgentStatus, 'CREATED'>; }

@Controller('developer/hive')
@UseGuards(DeveloperAccessGuard)
export class HiveController {
  constructor(private readonly hive: HiveService) {}
  private userId(request: Request) { return request.user!.userId; }

  @Get('status') async status(@Req() request: Request) {
    const state = await this.hive.getState(this.userId(request));
    return { enabled: state.config.enabled, masterStatus: 'IDLE', parentCount: state.agents.filter((agent) => agent.role === 'SUPERVISOR' && agent.status !== 'ARCHIVED').length, workerCount: state.agents.filter((agent) => agent.role === 'WORKER' && agent.status !== 'ARCHIVED').length };
  }
  @Get('config') async config(@Req() request: Request) { return (await this.hive.getState(this.userId(request))).config; }
  @Patch('config') updateConfig(@Req() request: Request, @Body() body: UpdateHiveConfigDto) { return this.hive.updateConfig(this.userId(request), body); }
  @Post('enable') enable(@Req() request: Request) { return this.hive.setEnabled(this.userId(request), true); }
  @Post('disable') disable(@Req() request: Request) { return this.hive.setEnabled(this.userId(request), false); }
  @Get('agents') async agents(@Req() request: Request) { return { agents: (await this.hive.getState(this.userId(request))).agents }; }
  @Get('agents/hierarchy') hierarchy(@Req() request: Request) { return this.hive.hierarchy(this.userId(request)); }
  @Get('events') async events(@Req() request: Request) { return { events: (await this.hive.getState(this.userId(request))).events }; }
  @Post('agents') createAgent(@Req() request: Request, @Body() body: CreateHiveAgentDto) { return this.hive.createAgent(this.userId(request), body); }
  @Post('agents/:id/status') transition(@Req() request: Request, @Param('id') id: string, @Body() body: HiveAgentActionDto) { return this.hive.transition(this.userId(request), id, body.status); }
}

