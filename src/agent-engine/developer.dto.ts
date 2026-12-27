import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsOptional, IsString, IsUUID, MaxLength, ValidateNested } from 'class-validator';
import { Type } from 'class-transformer';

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

  @IsOptional()
  @IsUUID()
  connectionRequestId?: string;
}

export class DeveloperProjectFileDto {
  @IsString()
  @MaxLength(240)
  path!: string;

  @IsString()
  @MaxLength(100_000)
  content!: string;
}

export class DeveloperProjectImportDto {
  @IsString()
  @MaxLength(80)
  folderName!: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => DeveloperProjectFileDto)
  files!: DeveloperProjectFileDto[];
}

export class DeveloperUndoChangeDto {
  @IsUUID()
  changeId!: string;

  @IsUUID()
  sessionId!: string;

  @IsOptional()
  @IsUUID()
  workspaceId!: string;

  @IsUUID()
  taskId!: string;
}

export class DeveloperUndoTaskDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @IsUUID(undefined, { each: true })
  changeIds!: string[];

  @IsUUID()
  sessionId!: string;

  @IsUUID()
  taskId!: string;

  @IsOptional()
  @IsUUID()
  workspaceId?: string;
}
