export default () => ({
  port: Number(process.env.API_PORT ?? 3001),
  sessionSecret: process.env.SESSION_SECRET ?? '',
  sessionTtlSeconds: Number(process.env.SESSION_TTL_SECONDS ?? 2592000),
  signedUrlTtlSeconds: Number(process.env.SIGNED_URL_TTL_SECONDS ?? 900),
  // 单个 Worker 进程同时处理的任务数；渲染吃 CPU，默认保守取 2。
  workerConcurrency: Math.max(
    1,
    Math.min(16, Number.parseInt(process.env.WORKER_CONCURRENCY ?? '2', 10) || 2),
  ),
  databaseUrl: process.env.DATABASE_URL ?? '',
  redisUrl: process.env.REDIS_URL ?? 'redis://127.0.0.1:6379',
  renderFontPath: process.env.RENDER_FONT_PATH ?? 'C:/Windows/Fonts/msyh.ttc',
  paymentWebhookSecret: process.env.PAYMENT_WEBHOOK_SECRET ?? 'sandbox-dev-webhook-secret',
  // Skill 沙箱：skill 包根目录、产物隔离区、ffmpeg 绝对路径、单次渲染超时
  skillPackRoot: process.env.SKILL_PACK_ROOT ?? '',
  skillQuarantineRoot: process.env.SKILL_QUARANTINE_ROOT ?? '',
  skillRunTimeoutMs: Number(process.env.SKILL_RUN_TIMEOUT_MS ?? 180_000),
  ffmpegPath: process.env.FFMPEG_PATH ?? 'ffmpeg',
  deepseek: {
    baseUrl: process.env.DEEPSEEK_BASE_URL ?? 'https://api.deepseek.com',
    apiKey: process.env.DEEPSEEK_API_KEY ?? '',
    model: process.env.DEEPSEEK_TEXT_MODEL ?? 'deepseek-v4-pro',
  },
  dashscope: {
    apiKey: process.env.DASHSCOPE_API_KEY ?? '',
    model: process.env.DASHSCOPE_TTS_MODEL ?? 'qwen-audio-3.1-tts-flash',
    voice: process.env.DASHSCOPE_TTS_VOICE ?? 'longwan',
  },
  oss: {
    region: process.env.OSS_REGION ?? '',
    bucket: process.env.OSS_BUCKET ?? '',
    accessKeyId: process.env.OSS_ACCESS_KEY_ID ?? '',
    accessKeySecret: process.env.OSS_ACCESS_KEY_SECRET ?? '',
  },
});
