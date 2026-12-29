import { IsBoolean, IsInt, IsOptional, Max, Min } from 'class-validator';

export class UpdateHiveConfigDto {
  @IsOptional() @IsBoolean() enabled?: boolean;
  @IsOptional() @IsInt() @Min(1) @Max(32) max_agents?: number;
  @IsOptional() @IsInt() @Min(1) @Max(3) max_hierarchy_depth?: number;
  @IsOptional() @IsInt() @Min(0) @Max(8) max_parent_agents?: number;
  @IsOptional() @IsInt() @Min(1) @Max(24) max_worker_agents?: number;
  @IsOptional() @IsInt() @Min(1) @Max(8) max_concurrent_agents?: number;
  @IsOptional() @IsInt() @Min(1000) @Max(100000) max_token_budget?: number;
  @IsOptional() @IsInt() @Min(5) @Max(900) max_execution_time?: number;
  @IsOptional() @IsInt() @Min(2) @Max(32) supervisor_creation_threshold?: number;
  @IsOptional() @IsBoolean() performance_evaluation_enabled?: boolean;
  @IsOptional() @IsBoolean() automatic_promotion_enabled?: boolean;
  @IsOptional() @IsBoolean() automatic_demotion_enabled?: boolean;
  @IsOptional() @IsBoolean() automatic_worker_reassignment_enabled?: boolean;
}

