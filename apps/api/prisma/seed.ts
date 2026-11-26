import {
  BillingPeriod,
  ConfigStatus,
  PlanStatus,
  PrismaClient,
  ProviderKind,
  Role,
  SkillStatus,
} from '@prisma/client';
import { hash } from '@node-rs/argon2';
import {
  CREDIT_CONSUME_KEY,
  CREDIT_RULES_KEY,
  LIFECYCLE_KEY,
  MEDIA_DEFAULTS_KEY,
  SLO_BASELINE_KEY,
  USAGE_LIMITS_KEY,
  creditConsumeOrder,
  creditPackCatalog,
  creditRules,
  lifecycleRetention,
  mediaDefaults,
  planCatalog,
  sloBaseline,
  usageLimits,
} from '../src/config/defaults';

const prisma = new PrismaClient();

async function seedConfigSettings() {
  const settings = [
    { key: CREDIT_RULES_KEY, category: 'credits', value: creditRules },
    { key: CREDIT_CONSUME_KEY, category: 'credits', value: creditConsumeOrder },
    { key: USAGE_LIMITS_KEY, category: 'limits', value: usageLimits },
    { key: MEDIA_DEFAULTS_KEY, category: 'media', value: mediaDefaults },
    { key: LIFECYCLE_KEY, category: 'lifecycle', value: lifecycleRetention },
    { key: SLO_BASELINE_KEY, category: 'slo', value: sloBaseline },
  ];

  for (const setting of settings) {
    await prisma.configSetting.upsert({
      where: { key: setting.key },
      create: { key: setting.key, category: setting.category, value: setting.value },
      update: { category: setting.category, value: setting.value },
    });
  }
}

async function seedPlans() {
  for (const plan of planCatalog) {
    const planRow = await prisma.plan.upsert({
      where: { code_version: { code: plan.code, version: 1 } },
      create: {
        code: plan.code,
        version: 1,
        name: plan.name,
        status: PlanStatus.PUBLISHED,
        publishedAt: new Date(),
      },
      update: {
        name: plan.name,
        status: PlanStatus.PUBLISHED,
        publishedAt: new Date(),
      },
    });

    for (const tier of plan.tiers) {
      const tierRow = await prisma.planCreditTier.upsert({
        where: { planId_code: { planId: planRow.id, code: tier.code } },
        create: {
          planId: planRow.id,
          code: tier.code,
          monthlyCredits: tier.monthlyCredits,
          isDefault: tier.isDefault,
        },
        update: {
          monthlyCredits: tier.monthlyCredits,
          isDefault: tier.isDefault,
        },
      });

      for (const [period, amountCny] of Object.entries(tier.prices)) {
        await prisma.planPrice.upsert({
          where: {
            tierId_period: {
              tierId: tierRow.id,
              period: period as BillingPeriod,
            },
          },
          create: {
            tierId: tierRow.id,
            period: period as BillingPeriod,
            amountCny,
          },
          update: { amountCny },
        });
      }
    }
  }
}

async function seedCreditPacks() {
  for (const pack of creditPackCatalog) {
    await prisma.creditPack.upsert({
      where: { code: pack.code },
      create: {
        code: pack.code,
        credits: pack.credits,
        priceCny: pack.priceCny,
        status: ConfigStatus.ENABLED,
      },
      update: {
        credits: pack.credits,
        priceCny: pack.priceCny,
        status: ConfigStatus.ENABLED,
      },
    });
  }
}

async function seedProviders() {
  const providers = [
    {
      kind: ProviderKind.TEXT,
      code: 'DEEPSEEK_V4_PRO',
      version: 1,
      name: 'DeepSeek v4 Pro',
      modelId: 'deepseek-v4-pro',
      status: ConfigStatus.TESTING,
      secretRef: 'DEEPSEEK_API_KEY',
      capabilities: { baseUrlEnv: 'DEEPSEEK_BASE_URL', jsonOutput: true },
    },
    {
      kind: ProviderKind.TTS,
      code: 'QWEN_AUDIO_3_1_TTS_FLASH',
      version: 1,
      name: 'Qwen Audio 3.1 TTS Flash',
      modelId: 'qwen-audio-3.1-tts-flash',
      status: ConfigStatus.TESTING,
      secretRef: 'DASHSCOPE_API_KEY',
      capabilities: { voiceEnv: 'DASHSCOPE_TTS_VOICE', realtime: true },
    },
    {
      kind: ProviderKind.VIDEO,
      code: 'VIDEO_MODEL_PLACEHOLDER',
      version: 1,
      name: '文生视频模型（待配置）',
      modelId: 'TBD',
      status: ConfigStatus.DISABLED,
      secretRef: null,
      capabilities: { note: '上线前由管理员配置并测试' },
    },
  ];

  for (const provider of providers) {
    await prisma.providerConfig.upsert({
      where: {
        kind_code_version: {
          kind: provider.kind,
          code: provider.code,
          version: provider.version,
        },
      },
      create: provider,
      update: {
        name: provider.name,
        modelId: provider.modelId,
        status: provider.status,
        secretRef: provider.secretRef,
        capabilities: provider.capabilities,
      },
    });
  }
}

/** 官网品牌与 FAQ（可在管理后台「站点设置」中修改）。 */
async function seedSiteContent() {
  await prisma.configSetting.upsert({
    where: { key: 'site.brand' },
    create: {
      key: 'site.brand',
      category: 'site',
      value: {
        siteName: '文转视',
        logo: '',
        domain: 'localhost:3000',
        footer: '把公众号文章变成可发布的视频 · 关键事实可追溯，逐镜可控',
        themeColor: '#1f6feb',
        seo: { title: '文转视 — 公众号文章转视频', description: '粘贴文章，生成口播稿与分镜，逐镜确认后合成 MP4。' },
      },
    },
    update: {},
  });
  await prisma.configSetting.upsert({
    where: { key: 'site.faq' },
    create: {
      key: 'site.faq',
      category: 'site',
      value: [
        { question: '可以直接用公众号链接吗？', answer: '可以粘贴链接也可以直接粘贴正文。公众号有反爬限制，链接解析失败时建议改用正文，避免卡住流程。' },
        { question: 'AI 改编会改变我的观点吗？', answer: '关键句会标注原文依据；无法从原文映射的说法会标为「模型新增」，由你确认后再进入配音。' },
        { question: '积分怎么算？会过期吗？', answer: '套餐内积分逐月发放、当月有效，月末清零；积分包需有有效套餐才能购买，随订阅到期。具体消耗在管理后台「积分规则」可查。' },
        { question: '视频里的素材有版权吗？', answer: '用户上传素材需自行确认使用权，上传时须勾选授权声明；平台不把生成结果承诺为已获版权许可。' },
        { question: '支持哪些画面方式？', answer: '每个镜头可选信息图 Skill、自有素材 B-roll 或文生视频（后者接入后可生成动态画面）。' },
        { question: '能导出什么格式？', answer: '合成后提供 MP4 成片，并可导出 SRT 字幕、口播稿、分镜表与项目清单。' },
      ],
    },
    update: {},
  });
}

/** 默认支付配置（均为沙箱/演示，真实商户凭证由管理员在后台填写）。 */
async function seedPaymentConfigs() {
  const configs = [
    { key: 'payment.ALIPAY', value: { enabled: true, sandbox: true, merchantId: '', callbackUrl: '', note: '演示环境：订单可用沙箱支付验收，真实商户凭证待配置' } },
    { key: 'payment.WECHAT', value: { enabled: true, sandbox: true, merchantId: '', callbackUrl: '', note: '演示环境：订单可用沙箱支付验收，真实商户凭证待配置' } },
    { key: 'payment.OFFLINE_TRANSFER', value: { enabled: true, sandbox: true, offlineNote: '请转账后在订单中心申报流水，管理员核账后到账', offlineQrKey: '' } },
  ];
  for (const cfg of configs) {
    await prisma.configSetting.upsert({
      where: { key: cfg.key },
      create: { key: cfg.key, category: 'payment', value: cfg.value },
      update: {},
    });
  }
}

/** 内置 Skill：信息图类，供分镜「Skill 方式」使用。 */
async function seedSkills() {
  const skills = [
    {
      code: 'data_chart',
      name: '数据图表信息图',
      manifest: { description: '把数字与对比渲染成动态条形/折线信息图', inputs: ['title', 'dataPoints'], category: 'infographic' },
    },
    {
      code: 'concept_flow',
      name: '概念流程图',
      manifest: { description: '把步骤与关系渲染成节点连线图', inputs: ['title', 'steps'], category: 'infographic' },
    },
    {
      code: 'key_point_card',
      name: '要点强调卡',
      manifest: { description: '把核心论点渲染成逐条出现的强调卡', inputs: ['title', 'points'], category: 'infographic' },
    },
  ];
  for (const skill of skills) {
    await prisma.skillVersion.upsert({
      where: { code_version: { code: skill.code, version: 1 } },
      create: { ...skill, version: 1, status: SkillStatus.PUBLISHED, license: '平台内置' },
      update: { name: skill.name, manifest: skill.manifest, status: SkillStatus.PUBLISHED },
    });
  }
}

/** 示例博客，让官网 /blog 有真实内容。 */
async function seedBlogs() {
  const posts = [
    {
      slug: 'why-facts-matter',
      title: '为什么文章转视频，事实可追溯比画面好看更重要',
      summary: '自动把文章变成视频的工具很多，但财经、投资类内容最怕的是"编"。分享我们如何把每句话锚定回原文。',
      content: '# 为什么事实可追溯更重要\n\n把公众号文章转成视频，最容易做到的是"看起来像那么回事"：配音流畅、素材漂亮、字幕齐全。\n\n但知识类内容真正的风险是编造——模型为了让口播更顺，会把一个模糊的说法写成确定的结论。\n\n我们的做法是：每个关键主张都标注原文依据，无法从原文映射的内容标记为「模型新增」，由作者确认后才进入配音。\n\n这不代表画面不重要，而是先保证不出错，再谈好不好看。',
      author: '文转视团队',
      tags: ['产品', '事实核查'],
      status: 'PUBLISHED',
      publishedAt: new Date(),
    },
    {
      slug: 'three-shot-sources',
      title: '三种画面来源怎么选：Skill、自有素材与文生视频',
      summary: '信息图、B-roll、生成式画面各有适用场景。按内容类型选，而不是一律用最炫的。',
      content: '# 三种画面来源怎么选\n\n**信息图 Skill**：适合数字、对比、流程类内容，画面随数据变化，信息密度高。\n\n**自有素材 B-roll**：适合你有真实拍摄或合规图库的内容，可信度最高，但需要自己准备素材并声明使用权。\n\n**文生视频**：适合抽象概念的氛围画面，接入后可按镜头生成动态背景。\n\n一个原则是：能用信息图讲清楚的，不要用纯装饰画面。',
      author: '文转视团队',
      tags: ['教程', '分镜'],
      status: 'PUBLISHED',
      publishedAt: new Date(),
    },
  ];
  for (const post of posts) {
    const existing = await prisma.blogPost.findUnique({ where: { slug: post.slug } });
    if (existing) {
      await prisma.blogPost.update({ where: { slug: post.slug }, data: { ...post } });
    } else {
      await prisma.blogPost.create({ data: post });
    }
  }
}

/** 开发/验收用超级管理员。生产部署后应立即修改密码或禁用此账号。 */
async function seedAdmin() {
  const email = process.env.ADMIN_EMAIL ?? 'admin@makevideo.local';
  const password = process.env.ADMIN_PASSWORD ?? 'Admin12345';
  const existing = await prisma.user.findUnique({ where: { email } });
  if (existing) {
    await prisma.user.update({ where: { id: existing.id }, data: { role: Role.SUPER_ADMIN, status: 'ACTIVE' } });
    return;
  }
  const passwordHash = await hash(password);
  await prisma.user.create({
    data: {
      email,
      passwordHash,
      role: Role.SUPER_ADMIN,
      displayName: '系统管理员',
      workspace: { create: { name: '管理员工作区' } },
    },
  });
}

async function main() {
  await seedConfigSettings();
  await seedPlans();
  await seedCreditPacks();
  await seedProviders();
  await seedSiteContent();
  await seedPaymentConfigs();
  await seedSkills();
  await seedBlogs();
  await seedAdmin();
  console.log('Seed completed: config settings, plans, credit packs, providers, site content, skills, blogs, admin.');
}

main()
  .catch((error) => {
    console.error(error);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
