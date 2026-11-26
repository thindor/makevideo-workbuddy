/** 新用户注册赠送的试用积分（无需付费即可跑通完整链路） */
export const trialCredits = {
  credits: 3000,
  validDays: 30,
} as const;

export const CREDIT_RULES_KEY = 'credits.rules';
export const CREDIT_CONSUME_KEY = 'credits.consume_order';
export const USAGE_LIMITS_KEY = 'limits.usage';
export const MEDIA_DEFAULTS_KEY = 'media.defaults';
export const LIFECYCLE_KEY = 'lifecycle.retention';
export const SLO_BASELINE_KEY = 'slo.baseline';

export const creditRules = {
  currencyPerCreditCny: 0.01,
  operations: {
    ARTICLE_ANALYZE: 20,
    SCRIPT_GENERATE: 50,
    STORYBOARD_PLAN: 80,
    TTS_PREVIEW: 5,
    TTS_FULL_PER_1000_CHARS: 20,
    TTS_FULL_MINIMUM: 10,
    SKILL_RUN: 30,
    BROLL_PROCESS: 10,
    VIDEO_GENERATE_5S_720P: 150,
    RENDER_PER_MINUTE: 30,
    RENDER_MINIMUM: 30,
  },
  failurePolicy: {
    platformFault: 'NO_CHARGE',
    userInputCausesProviderCharge: 'CHARGE_ACTUAL',
    providerStateUnknown: 'HOLD_RESERVATION',
  },
} as const;

export const creditConsumeOrder = {
  strategy: 'FEFO',
  description: '先到期先扣；同到期日先套餐月度积分，后积分包',
  reminderDaysBeforeExpiry: [7, 1],
  manualAdjustment: {
    role: 'SUPER_ADMIN',
    maxCreditsPerUserPerMonth: 5000,
    reasonRequired: true,
  },
  refundPolicy: 'REVERSE_FROM_FUTURE_BATCHES_NO_NEGATIVE_BALANCE',
} as const;

export const usageLimits = {
  maxArticleChars: 20000,
  maxVideoDurationSec: 600,
  defaultVideoDurationSec: 180,
  maxShotsPerProject: 60,
  concurrentGenerationTasksPerUser: 3,
  concurrentRenderTasksPerUser: 1,
  providerRetryLimit: 3,
  storageQuotaBytesPerUser: 5 * 1024 * 1024 * 1024,
  maxImageUploadBytes: 20 * 1024 * 1024,
  maxVideoUploadBytes: 500 * 1024 * 1024,
  allowedImageMimeTypes: ['image/jpeg', 'image/png', 'image/webp'],
  allowedVideoMimeTypes: ['video/mp4', 'video/quicktime'],
} as const;

export const mediaDefaults = {
  aspectRatio: '9:16',
  alternateAspectRatio: '16:9',
  width: 1080,
  height: 1920,
  fps: 30,
  videoCodec: 'h264',
  audioCodec: 'aac',
  container: 'mp4',
  subtitle: {
    fontFamily: 'Source Han Sans SC',
    fontSizeAt1080Width: 36,
    safeAreaBottomPx: 250,
    maxCharsPerLine: 18,
  },
  backgroundMusic: 'USER_UPLOAD_ONLY',
} as const;

export const lifecycleRetention = {
  softDeleteWindowDays: 30,
  physicalCleanupAfterDays: 31,
  failedTempFileTtlHours: 24,
  databaseBackupRetentionDays: 30,
  objectVersionRetentionDays: 30,
  orderAndAuditRetentionYears: 5,
  providerArtifactRetentionDays: 7,
} as const;

export const sloBaseline = {
  pageP95Ms: 2000,
  apiP95Ms: 500,
  articleImportMaxSec: 30,
  queueNoticeThresholdSec: 120,
  taskTimeoutMin: 30,
  rpoHours: 24,
  rtoHours: 4,
} as const;

export const planCatalog = [
  {
    code: 'BASIC',
    name: '基础版',
    tiers: [
      { code: 'DEFAULT', monthlyCredits: 6000, isDefault: true, prices: { MONTHLY: 5900, QUARTERLY: 15900, YEARLY: 56800 } },
    ],
  },
  {
    code: 'PRO',
    name: '进阶版',
    tiers: [
      { code: 'DEFAULT', monthlyCredits: 10000, isDefault: true, prices: { MONTHLY: 9900, QUARTERLY: 26900, YEARLY: 95800 } },
    ],
  },
  {
    code: 'MAX',
    name: '专业版',
    tiers: [
      { code: 'DEFAULT', monthlyCredits: 21000, isDefault: true, prices: { MONTHLY: 19900, QUARTERLY: 53900, YEARLY: 191000 } },
    ],
  },
] as const;

export const creditPackCatalog = [
  { code: 'PACK_30', credits: 3000, priceCny: 3000 },
  { code: 'PACK_100', credits: 11000, priceCny: 10000 },
] as const;
