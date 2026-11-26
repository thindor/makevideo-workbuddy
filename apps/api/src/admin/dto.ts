import { Type } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsDefined,
  IsEmail,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  Max,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { BillingPeriod, PaymentProvider, ProviderKind, Role, SkillStatus, ConfigStatus } from '@prisma/client';

/** 统一分页参数：page 从 1 开始，pageSize 最大 100。 */
export class PaginationDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page: number = 1;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  pageSize: number = 20;
}

export class ListQueryDto extends PaginationDto {
  @IsOptional()
  @IsString()
  keyword?: string;

  @IsOptional()
  @IsString()
  status?: string;
}

export class ListAdminProjectsQueryDto extends PaginationDto {
  @IsOptional()
  @IsString()
  keyword?: string;

  @IsOptional()
  @IsString()
  stage?: string;

  @IsOptional()
  @IsString()
  workspaceId?: string;
}

export class ListOssObjectsQueryDto {
  @IsOptional()
  @IsString()
  prefix?: string;

  @IsOptional()
  @IsString()
  marker?: string;

  @IsOptional()
  @IsString()
  maxKeys?: string;
}

export class DeleteOssObjectDto {
  @IsString()
  @MinLength(1)
  objectKey!: string;
}

export class ListOrdersQueryDto extends PaginationDto {
  @IsOptional()
  @IsString()
  status?: string;

  @IsOptional()
  @IsString()
  provider?: string;

  @IsOptional()
  @IsString()
  kind?: string;
}

export class ListAuditLogsQueryDto extends PaginationDto {
  @IsOptional()
  @IsString()
  action?: string;

  @IsOptional()
  @IsString()
  targetType?: string;

  @IsOptional()
  @IsString()
  actorId?: string;
}

export class CreateAdminDto {
  @IsEmail({}, { message: '邮箱格式不正确' })
  email!: string;

  @IsString()
  @MinLength(8, { message: '密码至少 8 位' })
  password!: string;

  @IsIn(Object.values(Role), { message: '角色不合法' })
  role!: Role;

  @IsOptional()
  @IsString()
  displayName?: string;
}

export class UpdateAdminDto {
  @IsOptional()
  @IsIn(Object.values(Role), { message: '角色不合法' })
  role?: Role;

  @IsOptional()
  @IsString()
  displayName?: string;

  @IsOptional()
  @IsIn(['ACTIVE', 'SUSPENDED', 'DISABLED'], { message: '状态不合法' })
  status?: string;
}

export class UpdateUserStatusDto {
  @IsIn(['ACTIVE', 'SUSPENDED'], { message: '状态只能是 ACTIVE 或 SUSPENDED' })
  status!: string;
}

export class AdjustCreditsDto {
  @IsInt({ message: '积分必须是整数（可为负数）' })
  credits!: number;

  @IsString()
  @MinLength(1, { message: '调整原因必填' })
  reason!: string;
}

class PricesDto {
  @IsInt()
  @Min(0)
  MONTHLY!: number;

  @IsInt()
  @Min(0)
  QUARTERLY!: number;

  @IsInt()
  @Min(0)
  YEARLY!: number;
}

export class TierDefaultDto {
  @IsString()
  @MinLength(1)
  code!: string;

  @IsInt()
  @Min(0)
  monthlyCredits!: number;

  @IsOptional()
  @IsBoolean()
  isDefault?: boolean;

  @ValidateNested()
  @Type(() => PricesDto)
  prices!: PricesDto;
}

export class CreatePlanDto {
  @IsString()
  @MinLength(1, { message: '套餐 code 必填' })
  code!: string;

  @IsString()
  @MinLength(1, { message: '套餐名称必填' })
  name!: string;

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => TierDefaultDto)
  tierDefaults!: TierDefaultDto[];
}

export class UpdatePlanDto {
  @IsString()
  @MinLength(1, { message: '套餐名称必填' })
  name!: string;

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => TierDefaultDto)
  tierDefaults!: TierDefaultDto[];
}

export class CreateCreditPackDto {
  @IsString()
  @MinLength(1)
  code!: string;

  @IsInt()
  @Min(1)
  credits!: number;

  @IsInt()
  @Min(0)
  priceCny!: number;

  @IsOptional()
  @IsIn(Object.values(ConfigStatus))
  status?: ConfigStatus;
}

export class UpdateCreditPackDto {
  @IsOptional()
  @IsString()
  @MinLength(1)
  code?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  credits?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  priceCny?: number;

  @IsOptional()
  @IsIn(Object.values(ConfigStatus))
  status?: ConfigStatus;
}

export class ConfirmManualDto {
  @IsString()
  @MinLength(1, { message: '核账备注必填' })
  reviewNote!: string;
}

export class RefundDto {
  @IsString()
  @MinLength(1, { message: '退款原因必填' })
  reason!: string;
}

export class PutPaymentConfigDto {
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @IsOptional()
  @IsString()
  merchantId?: string;

  @IsOptional()
  @IsBoolean()
  sandbox?: boolean;

  @IsOptional()
  @IsString()
  callbackUrl?: string;

  @IsOptional()
  @IsString()
  offlineQrKey?: string;

  @IsOptional()
  @IsString()
  offlineNote?: string;
}

export class PutConfigValueDto {
  @IsObject({ message: 'value 必须是 JSON 对象' })
  value!: Record<string, unknown>;
}

export class CreateModelDto {
  @IsIn(Object.values(ProviderKind), { message: '模型类型不合法' })
  kind!: ProviderKind;

  @IsString()
  @MinLength(1)
  code!: string;

  @IsString()
  @MinLength(1)
  name!: string;

  @IsString()
  @MinLength(1)
  modelId!: string;

  @IsOptional()
  @IsObject()
  capabilities?: Record<string, unknown>;

  @IsOptional()
  @IsObject()
  costConfig?: Record<string, unknown>;

  @IsOptional()
  @IsString()
  apiKeyRef?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(1000)
  weight?: number;
}

export class UpdateModelDto {
  @IsOptional()
  @IsIn(Object.values(ProviderKind), { message: '模型类型不合法' })
  kind?: ProviderKind;

  @IsOptional()
  @IsString()
  @MinLength(1)
  code?: string;

  @IsOptional()
  @IsString()
  @MinLength(1)
  name?: string;

  @IsOptional()
  @IsString()
  @MinLength(1)
  modelId?: string;

  @IsOptional()
  @IsObject()
  capabilities?: Record<string, unknown>;

  @IsOptional()
  @IsObject()
  costConfig?: Record<string, unknown>;

  @IsOptional()
  @IsString()
  apiKeyRef?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(1000)
  weight?: number;
}

export class UpdateModelStatusDto {
  @IsIn([ConfigStatus.ENABLED, ConfigStatus.DISABLED], { message: '状态只能是 ENABLED 或 DISABLED' })
  status!: ConfigStatus;
}

export class UpdateModelRoutingDto {
  @IsBoolean()
  affinityEnabled!: boolean;
}

export class CreateSkillDto {
  @IsString()
  @MinLength(1)
  code!: string;

  @IsString()
  @MinLength(1)
  name!: string;

  @IsObject({ message: 'manifest 必须是 JSON 对象' })
  manifest!: Record<string, unknown>;

  @IsOptional()
  @IsString()
  demoObjectKey?: string;

  @IsOptional()
  @IsString()
  license?: string;
}

export class UpdateSkillStatusDto {
  @IsIn(Object.values(SkillStatus), { message: '技能状态不合法' })
  status!: SkillStatus;
}

export class UpdateSkillDto {
  @IsOptional()
  @IsString()
  @MinLength(1)
  name?: string;

  @IsOptional()
  @IsObject({ message: 'manifest 必须是 JSON 对象' })
  manifest?: Record<string, unknown>;

  @IsOptional()
  @IsString()
  demoObjectKey?: string;

  @IsOptional()
  @IsString()
  license?: string;
}

export class PreviewSkillDto {
  @IsString()
  @MinLength(1)
  code!: string;

  @IsOptional()
  @IsObject()
  inputs?: Record<string, unknown>;

  @IsOptional()
  @IsInt()
  @Min(2)
  @Max(20)
  durationSec?: number;
}

export class PutSiteSettingDto {
  // 站点品牌是对象，FAQ 是数组；这里只要求有值，具体结构由 service 按 key 校验。
  @IsDefined()
  value!: unknown;

  @IsOptional()
  @IsIn(['oss', 'site'], { message: 'category 只能是 oss 或 site' })
  category?: 'oss' | 'site';
}

export class CreateMediaUploadDto {
  @IsString()
  @MinLength(1)
  fileName!: string;

  @IsString()
  @MinLength(1)
  mimeType!: string;

  @IsInt()
  @Min(1)
  sizeBytes!: number;

  @IsOptional()
  @IsIn(['skill', 'home'])
  scope?: 'skill' | 'home';
}

export class SaveSkillDemoDto {
  @IsString()
  @MinLength(1)
  code!: string;

  @IsString()
  @MinLength(1)
  objectKey!: string;
}

export class SaveHomeVideosDto {
  @IsArray()
  items!: Array<Record<string, unknown>>;
}

export class CreateBlogDto {
  @IsString()
  @MinLength(1, { message: '标题必填' })
  title!: string;

  @IsString()
  @MinLength(1, { message: 'slug 必填' })
  slug!: string;

  @IsOptional()
  @IsString()
  summary?: string;

  @IsString()
  @MinLength(1, { message: '正文必填' })
  content!: string;

  @IsOptional()
  @IsString()
  coverKey?: string;

  @IsOptional()
  @IsString()
  author?: string;

  @IsOptional()
  @IsArray()
  tags?: string[];

  @IsOptional()
  @IsObject()
  seo?: Record<string, unknown>;
}

export class UpdateBlogDto {
  @IsOptional()
  @IsString()
  @MinLength(1)
  title?: string;

  @IsOptional()
  @IsString()
  @MinLength(1)
  slug?: string;

  @IsOptional()
  @IsString()
  summary?: string;

  @IsOptional()
  @IsString()
  @MinLength(1)
  content?: string;

  @IsOptional()
  @IsString()
  coverKey?: string;

  @IsOptional()
  @IsString()
  author?: string;

  @IsOptional()
  @IsArray()
  tags?: string[];

  @IsOptional()
  @IsObject()
  seo?: Record<string, unknown>;
}

export class CreateDeletionDto {
  @IsString()
  @MinLength(1, { message: 'targetType 必填' })
  targetType!: string;

  @IsString()
  @MinLength(1, { message: 'targetId 必填' })
  targetId!: string;

  @IsString()
  @MinLength(1, { message: 'workspaceId 必填' })
  workspaceId!: string;
}

// 以下常量导出供 service 复用，避免各处硬编码枚举字符串。
export const BILLING_PERIODS: BillingPeriod[] = [
  BillingPeriod.MONTHLY,
  BillingPeriod.QUARTERLY,
  BillingPeriod.YEARLY,
];

export const PAYMENT_PROVIDERS: PaymentProvider[] = Object.values(PaymentProvider);
