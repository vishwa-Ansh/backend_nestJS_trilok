import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsObject,
  IsOptional,
  Matches,
  IsString,
  IsUrl,
  IsUUID,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';

export class ChatMessageDto {
  @IsIn(['user', 'assistant'])
  role!: 'user' | 'assistant';

  @IsString()
  @MaxLength(200_000)
  content!: string;
}

export class ChatPluginDto {
  @IsString()
  @MaxLength(120)
  id!: string;

  @IsString()
  @MaxLength(160)
  name!: string;

  @IsOptional()
  @IsString()
  @MaxLength(2048)
  manifestUrl?: string;
}

export class ChatSearchContextDto {
  @IsString()
  @MaxLength(300)
  title!: string;

  @IsUrl({ protocols: ['http', 'https'], require_protocol: true })
  @MaxLength(2048)
  url!: string;

  @IsString()
  @MaxLength(2000)
  description!: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  age?: string | null;
}

export class ChatResearchSourceDto {
  @IsString()
  @MaxLength(300)
  title!: string;

  @IsUrl({ protocols: ['http', 'https'], require_protocol: true })
  @MaxLength(2048)
  url!: string;

  @IsString()
  @MaxLength(12_000)
  content!: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  age?: string | null;
}

export class ChatBrowserContextPageDto {
  @IsString()
  @MaxLength(200)
  tabId!: string;

  @IsString()
  @MaxLength(300)
  title!: string;

  @IsUrl({ protocols: ['http', 'https'], require_protocol: true })
  @MaxLength(2048)
  url!: string;

  @IsOptional()
  @IsUrl({ protocols: ['http', 'https'], require_protocol: true })
  @MaxLength(2048)
  faviconUrl?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  lastUpdatedAt?: string;

  @IsString()
  @MaxLength(12_000)
  text!: string;

  @IsOptional()
  @IsString()
  @MaxLength(400)
  selectedText?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(40)
  @IsString({ each: true })
  @MaxLength(2048, { each: true })
  links?: string[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(30)
  @IsString({ each: true })
  @MaxLength(300, { each: true })
  headings?: string[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @IsString({ each: true })
  @MaxLength(2000, { each: true })
  tables?: string[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(8)
  @IsString({ each: true })
  @MaxLength(3000, { each: true })
  codeSnippets?: string[];

  @IsOptional()
  @IsString()
  @MaxLength(500)
  metaDescription?: string;

  @IsOptional()
  @IsIn(['ready', 'loading', 'permission_unavailable', 'unsupported'])
  permissionStatus?: 'ready' | 'loading' | 'permission_unavailable' | 'unsupported';
}

export class ChatProjectContextDto {
  @IsString()
  @MaxLength(80)
  name!: string;

  @IsOptional()
  @IsString()
  @MaxLength(5000)
  instructions?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @ValidateNested({ each: true })
  @Type(() => ChatProjectDocumentContextDto)
  documents?: ChatProjectDocumentContextDto[];
}

export class ChatProjectDocumentContextDto {
  @IsString()
  @MaxLength(160)
  name!: string;

  @IsString()
  @MaxLength(40_000)
  content!: string;
}

export class ChatRequestDto {
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(8)
  @ValidateNested({ each: true })
  @Type(() => ChatBrowserContextPageDto)
  browserContext?: ChatBrowserContextPageDto[];

  @IsOptional()
  @IsIn(['ACTIVE_TAB', 'ALL_SHARED_TABS'])
  browserContextMode?: 'ACTIVE_TAB' | 'ALL_SHARED_TABS';

  @IsOptional()
  @IsString()
  @MaxLength(10)
  @Matches(/^[1-9]\d{0,9}$/)
  conversationId?: string;

  @IsOptional()
  @IsUUID()
  clientRequestId?: string;

  @IsOptional()
  @IsBoolean()
  developerModeEnabled?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  developerSessionId?: string;

  @IsOptional()
  @IsUUID()
  developerTaskId?: string;

  @IsOptional()
  @IsUUID()
  developerWorkspaceId?: string;

  @IsOptional()
  @IsIn(['automatic', 'manual', 'disabled'])
  webSearchMode?: 'automatic' | 'manual' | 'disabled';

  @IsOptional()
  @IsBoolean()
  webSearchUnavailable?: boolean;

  @IsOptional()
  @IsBoolean()
  agentMode?: boolean;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(64)
  @IsString({ each: true })
  @MaxLength(64, { each: true })
  agentTools?: string[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(8)
  @IsString({ each: true })
  @MaxLength(2048, { each: true })
  agentServers?: string[];

  @IsOptional()
  @IsBoolean()
  voiceConversation?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  model?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200_000)
  resumeContent?: string;

  @IsOptional()
  @IsIn(['concise', 'balanced', 'detailed'])
  responseStyle?: 'concise' | 'balanced' | 'detailed';

  @IsOptional()
  @IsObject()
  personalization?: Record<string, unknown>;

  @IsOptional()
  @ValidateNested()
  @Type(() => ChatProjectContextDto)
  projectContext?: ChatProjectContextDto;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => ChatPluginDto)
  plugins?: ChatPluginDto[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(8)
  @ValidateNested({ each: true })
  @Type(() => ChatSearchContextDto)
  webSearchContext?: ChatSearchContextDto[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(8)
  @ValidateNested({ each: true })
  @Type(() => ChatResearchSourceDto)
  researchContext?: ChatResearchSourceDto[];

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(60)
  @ValidateNested({ each: true })
  @Type(() => ChatMessageDto)
  messages!: ChatMessageDto[];
}

export class ChatToolsRequestDto {
  @IsArray()
  @ArrayMaxSize(8)
  @IsString({ each: true })
  @MaxLength(2048, { each: true })
  servers!: string[];
}
