import { ArrayMaxSize, IsArray, IsIn, IsObject, IsOptional, IsString, IsUUID, MaxLength, ValidateNested } from 'class-validator';
import { Type } from 'class-transformer';

export class ConversationMessageDto {
  @IsIn(['user', 'assistant'])
  role!: 'user' | 'assistant';

  @IsString()
  @MaxLength(200_000)
  content!: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @IsObject({ each: true })
  contentBlocks?: Record<string, unknown>[];

  @IsOptional()
  @IsUUID()
  clientRequestId?: string;
}

export class CreateConversationDto {
  @IsString()
  @MaxLength(160)
  title!: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(60)
  @ValidateNested({ each: true })
  @Type(() => ConversationMessageDto)
  messages?: ConversationMessageDto[];

  @IsOptional()
  @IsString()
  @MaxLength(10)
  projectId?: string;
}

export class UpdateConversationDto {
  @IsString()
  @MaxLength(160)
  title!: string;
}

export class AppendConversationMessageDto extends ConversationMessageDto {}

export class UpdateConversationMessageDto {
  @IsString()
  @MaxLength(200_000)
  content!: string;
}

export class MoveConversationProjectDto {
  @IsOptional()
  @IsString()
  @MaxLength(10)
  projectId!: string | null;
}

export class UpdateConversationWorkspacesDto {
  @IsArray()
  @ArrayMaxSize(100)
  workspaces!: Array<{ content: string; workspace: Record<string, unknown> }>;
}
