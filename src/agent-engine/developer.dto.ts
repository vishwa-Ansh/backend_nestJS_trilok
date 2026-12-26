import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';

export class DeveloperApprovalDto {
  @IsUUID()
  requestId!: string;

  @IsBoolean()
  approved!: boolean;
}

export class DeveloperWorkspaceDto {
  @IsString()
  @MaxLength(4096)
  path!: string;

  @IsOptional()
  @IsUUID()
  sessionId?: string;
}

export class DeveloperUndoChangeDto {
  @IsUUID()
  changeId!: string;

  @IsUUID()
  sessionId!: string;

  @IsOptional()
  @IsUUID()
  workspaceId!: string;

  @IsOptional()
  @IsUUID()
  taskId?: string;
}

export class DeveloperUndoTaskDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @IsUUID(undefined, { each: true })
  changeIds!: string[];

  @IsUUID()
  sessionId!: string;

  @IsOptional()
  @IsUUID()
  taskId?: string;

  @IsOptional()
  @IsUUID()
  workspaceId?: string;
}
