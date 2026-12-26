import { IsBoolean, IsString, IsUUID, MaxLength } from 'class-validator';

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
}
