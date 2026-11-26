import { AssetStatus } from '@prisma/client';
import { Type } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsEnum,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

export class UploadAuthorizationDto {
  @IsString()
  @MaxLength(500)
  fileName!: string;

  @IsString()
  @MaxLength(128)
  mimeType!: string;

  @IsInt()
  @Min(1)
  sizeBytes!: number;

  @IsOptional()
  @IsBoolean()
  licenseDeclared?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  uploaderNote?: string;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  tags?: string[];
}

export class CompleteAssetDto {
  @IsOptional()
  @IsString()
  @MaxLength(128)
  sha256?: string;

  /** 调用方提供的媒体元信息，如 durationMs / width / height / codec。 */
  @IsOptional()
  @IsObject()
  mediaMeta?: Record<string, unknown>;
}

export class UpdateAssetDto {
  @IsOptional()
  @IsString()
  @MaxLength(200)
  name?: string;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  tags?: string[];

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  licenseInfo?: string;

  @IsOptional()
  @IsBoolean()
  licenseDeclared?: boolean;
}

export class ListAssetsDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  pageSize?: number;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  keyword?: string;

  @IsOptional()
  @IsIn(['image', 'video'])
  mimeType?: 'image' | 'video';

  @IsOptional()
  @IsEnum(AssetStatus)
  status?: AssetStatus;
}
