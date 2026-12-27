import { IsBoolean } from 'class-validator';

export class UpdateDeveloperModeDto {
  @IsBoolean()
  enabled!: boolean;
}
