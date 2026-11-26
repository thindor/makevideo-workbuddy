import {
  IsArray,
  IsBoolean,
  IsEnum,
  IsInt,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import { AspectRatio, ScriptMode, ShotSource } from '@prisma/client';

export class SelectCandidateDto {
  @IsEnum(ShotSource)
  source!: ShotSource;

  @IsOptional()
  @IsString()
  assetId?: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  inPointMs?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  outPointMs?: number;

  @IsOptional()
  @IsNumber()
  @Min(0.1)
  playbackRate?: number;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  prompt?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  skillCode?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  modelCode?: string;
}

export class ConfirmAllDto {
  @IsOptional()
  @IsString()
  note?: string;
}

export class CreateProjectDto {
  @IsString()
  @MaxLength(200)
  title!: string;

  @IsString()
  @MaxLength(20000)
  content!: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  sourceUrl?: string;

  @IsOptional()
  @IsEnum(ScriptMode)
  scriptMode?: ScriptMode;

  @IsOptional()
  @IsEnum(AspectRatio)
  aspectRatio?: AspectRatio;
}

export class SaveScriptDto {
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ScriptParagraphDto)
  paragraphs!: ScriptParagraphDto[];
}

export class ScriptParagraphDto {
  @IsString()
  kind!: string;

  @IsString()
  text!: string;

  @IsOptional()
  @IsString()
  sourceReference?: string | null;

  @IsOptional()
  @IsBoolean()
  markedAsModelAdded?: boolean;
}

export class UpdateShotDto {
  @IsOptional()
  @IsString()
  scriptText?: string;

  @IsOptional()
  @IsNumber()
  @Min(0)
  startMs?: number;

  @IsOptional()
  @IsNumber()
  @Min(1)
  endMs?: number;

  @IsOptional()
  @IsString()
  subject?: string;

  @IsOptional()
  @IsString()
  action?: string;

  @IsOptional()
  @IsString()
  skillCode?: string;

  @IsOptional()
  @IsString()
  onScreenText?: string;

  @IsOptional()
  @IsBoolean()
  confirmed?: boolean;

  /** 画面脚本：主体/动作/数据/关系/强调/锚点/图标，用户可在渲染前直接改。 */
  @IsOptional()
  @IsObject()
  visualSpec?: Record<string, unknown>;
}

export class GenerateAudioDto {
  @IsOptional()
  @IsString()
  @MaxLength(64)
  voice?: string;

  @IsOptional()
  @IsBoolean()
  preview?: boolean;
}

export class PreviewTtsDto {
  @IsString()
  @MaxLength(500)
  text!: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  voice?: string;
}

export class SetShotSkillDto {
  @IsString()
  @MaxLength(64)
  skillCode!: string;

  @IsOptional()
  @IsObject()
  inputs?: Record<string, unknown>;

  @IsOptional()
  @IsObject()
  visualSpec?: Record<string, unknown>;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  reason?: string;
}
