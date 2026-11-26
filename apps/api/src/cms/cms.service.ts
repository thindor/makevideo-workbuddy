import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AppError, ErrorCode } from '../common/errors';
import { ListBlogsDto } from './dto';
import { StorageProvider } from '../providers/storage.provider';

export interface FaqItem {
  question: string;
  answer: string;
}

export interface LegalDoc {
  title: string;
  markdown: string;
  updatedAt: string;
}

/** 后台未编辑时使用的默认法律文本，Markdown 格式。 */
const LEGAL_DEFAULTS: Record<'terms' | 'privacy', LegalDoc> = {
  terms: {
    title: '服务条款',
    updatedAt: '2026-11-22',
    markdown: `以下为服务条款示例文本，仅用于产品演示与信息展示，不构成正式法律文件。正式上线前需由法务团队审核并根据实际业务、主体信息与所在地法律修订。

## 一、服务说明

本平台提供将文章（含公众号文章正文）转换为视频的在线工具服务，包括文章导入、口播稿生成、配音、分镜规划、整片合成与导出等功能。服务以「现状」提供，具体功能以你实际使用的版本为准。

## 二、账号与登录

你需要使用有效邮箱注册并妥善保管登录凭证。因账号凭证泄露、共享或转借造成的损失由你自行承担。我们发现异常行为时，有权采取限制、暂停或终止账号的措施。

## 三、积分、计费与退款原则

- 平台采用积分制计量服务用量，实际任务单价以生成时展示为准，积分不是现金、不可提现。
- **积分不是现金，不具备法定货币属性，不可提现、不可转让、不可兑换为现金。**
- 订阅套餐的积分按账期逐月发放，**未使用部分在月末清零，不累计、不结转至下月**。
- 积分包仅面向存在有效套餐的用户加购，用于当月临时补充，同样在账期结束时失效。
- 任务开始时先预占积分，成功后按实际用量结算；因平台侧故障失败时，预占积分全额退回。
- 虚拟服务一经开通，原则上不支持无理由退款。因平台原因导致服务长期不可用的，我们将按未消耗额度及实际情况协商处理；退款需经审核，且不以现金之外的方式返还。

## 四、素材与内容授权

你上传、粘贴或提供的文章、图片、音频、视频等素材，应由你自行确认拥有合法使用权或已获得必要授权。你对生成内容中使用的素材承担相应责任。

平台不对生成结果是否构成侵权、是否获得第三方版权许可作出承诺。生成内容仅供你按本服务用途使用，你应遵守发布平台的规则与适用法律法规。

## 五、模型与数据处理

为完成生成任务，我们会在最小必要范围内将你提交的正文、镜头描述等数据发送给所选的模型服务商进行处理。相关数据仅用于向你提供本次生成服务，不用于其他商业目的。详见[隐私政策](/privacy)。

## 六、账号与数据删除

你可以在「用户后台 → 账号设置」中提交账号注销申请。提交后我们将按流程核验身份并处理你的工作区数据；法律法规要求留存的信息将在留存期限届满后删除。

## 七、免责声明

我们会尽力保障服务稳定，但不对因网络、第三方服务商、不可抗力等原因造成的中断或延迟承担责任。你应自行备份重要内容。

## 八、条款更新

我们可能因业务调整更新本条款，更新后在页面公布。继续使用服务即视为你接受更新后的条款。`,
  },
  privacy: {
    title: '隐私政策',
    updatedAt: '2026-11-22',
    markdown: `以下为隐私政策示例文本，仅用于产品演示与信息展示，不构成正式法律文件。正式上线前需由法务团队审核，并结合实际数据处理活动、第三方服务商清单与适用法规修订。

## 一、我们收集的信息

- 账号信息：注册邮箱、经加盐哈希后的密码、显示名称（如填写）、角色与账号状态。
- 使用信息：你导入的正文、生成的口播稿与分镜、上传的素材文件及其元信息、任务状态与积分流水。
- 技术信息：登录会话标识、请求时间、IP 地址与设备信息，用于安全审计与故障排查。

## 二、信息的使用目的

我们仅将信息用于：向你提供文章转视频服务、完成积分计费与结算、保障账号与数据安全、响应你的客服请求，以及在法律允许范围内进行必要的运营统计。

## 三、模型服务商与第三方处理

为完成配音、文案改编与画面生成，我们会将完成任务所必需的数据（如正文片段、镜头描述、音色参数）发送给相应的模型服务商。这些数据仅用于本次生成请求，不用于模型训练或其他目的（服务商另有明确约定的除外）。

支付相关操作由支付服务商处理，我们不会存储完整的支付卡信息。对象存储服务用于保存你的素材与生成结果，并通过签名链接控制访问。

## 四、Cookie 与会话

我们使用 HttpOnly Cookie 保存登录会话（如 \`mv_session\`）与 CSRF 令牌（如 \`mv_csrf\`），用于维持登录状态与防范跨站请求伪造。你可以通过浏览器设置阻止 Cookie，但这将导致无法登录。

## 五、数据存储与安全

我们采用访问控制、传输加密、最小权限与审计日志等措施保护你的信息。但互联网环境不存在绝对安全，我们无法保证信息绝对不被未授权访问。

## 六、信息的保留与删除

你创建的稿件、素材与成片在账号存续期间保留。你可以在工作台中删除单个项目或素材；如需注销账号，请前往「用户后台 → 账号设置」提交注销申请，我们将按流程核验身份后处理工作区数据。

因法律法规、争议解决或安全审计需要，部分记录可能在法定期限内继续留存，期限届满后删除或匿名化处理。

## 七、你的权利

你可以在账号设置中查看与更新账户信息，也可以通过客服渠道请求导出、更正或删除你的个人信息。我们将在核验身份后依法响应。

## 八、政策更新

本政策可能随业务调整更新，更新后会在本页面公布。重大变更将通过站内通知或邮件告知。

## 九、联系我们

如对本政策有疑问，请通过产品内客服渠道联系我们。`,
  },
};

function toRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null;
}

function toStringArray(value: Prisma.JsonValue | null | undefined): string[] {
  if (Array.isArray(value)) {
    return value.filter((item): item is string => typeof item === 'string');
  }
  if (typeof value === 'string') return [value];
  return [];
}

@Injectable()
export class CmsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageProvider,
  ) {}

  /** 已发布文章列表：只暴露展示所需字段，不包含正文与后台配置。 */
  async listBlogs(query: ListBlogsDto) {
    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? 20;
    const search = query.search?.trim();
    const where: Prisma.BlogPostWhereInput = {
      status: 'PUBLISHED',
      publishedAt: { lte: new Date() },
    };
    if (search) {
      where.OR = [
        { title: { contains: search, mode: 'insensitive' } },
        { summary: { contains: search, mode: 'insensitive' } },
      ];
    }

    const posts = await this.prisma.blogPost.findMany({
      where,
      orderBy: [{ publishedAt: 'desc' }, { createdAt: 'desc' }],
    });
    // BlogPost 没有独立的 category 列，分类以 tags 承载，在内存中过滤以保证分页计数一致。
    const category = query.category?.trim().toLowerCase();
    const matched = category
      ? posts.filter((post) => toStringArray(post.tags).some((tag) => tag.toLowerCase() === category))
      : posts;

    return {
      items: matched.slice((page - 1) * pageSize, page * pageSize).map((post) => ({
        id: post.id,
        slug: post.slug,
        title: post.title,
        summary: post.summary ?? '',
        coverKey: post.coverKey ?? null,
        author: post.author ?? null,
        tags: toStringArray(post.tags),
        publishedAt: post.publishedAt,
      })),
      total: matched.length,
      page,
      pageSize,
    };
  }

  /** 文章详情：未发布或定时未到一律 404，seo 字段供前端设置 meta。 */
  async getBlog(slug: string) {
    const post = await this.prisma.blogPost.findUnique({ where: { slug } });
    if (
      !post ||
      post.status !== 'PUBLISHED' ||
      !post.publishedAt ||
      post.publishedAt.getTime() > Date.now()
    ) {
      throw new AppError(ErrorCode.NOT_FOUND, '文章不存在或尚未发布', 404);
    }
    return {
      id: post.id,
      slug: post.slug,
      title: post.title,
      summary: post.summary ?? '',
      content: post.content,
      coverKey: post.coverKey ?? null,
      coverAlt: post.coverAlt ?? null,
      author: post.author ?? null,
      tags: toStringArray(post.tags),
      publishedAt: post.publishedAt,
      seo:
        toRecord(post.seo) ?? {
          title: post.title,
          description: post.summary ?? post.title,
        },
    };
  }

  /** FAQ：后台配置优先，未配置时返回内置条目（价格取自已发布套餐） */
  async faq(): Promise<FaqItem[]> {
    const setting = await this.prisma.configSetting.findUnique({ where: { key: 'site.faq' } });
    if (setting && Array.isArray(setting.value) && setting.value.length > 0) {
      const configured = setting.value as unknown as Array<Record<string, unknown>>;
      return configured
        .filter(
          (item) =>
            !!item &&
            typeof item === 'object' &&
            typeof item.question === 'string' &&
            typeof item.answer === 'string',
        )
        .map((item) => ({ question: item.question as string, answer: item.answer as string }));
    }
    return this.defaultFaq();
  }

  /** 官网首页演示视频：后台配置对象键，这里现签播放地址，不暴露 OSS 配置。 */
  async homeVideos(): Promise<Array<{ title: string; subtitle: string; description: string; badge: string; url: string }>> {
    const setting = await this.prisma.configSetting.findUnique({ where: { key: 'site.home_videos' } });
    if (!setting || !Array.isArray(setting.value)) return [];
    const rows = setting.value
      .filter((item) => item && typeof item === 'object' && !Array.isArray(item))
      .map((item) => item as Record<string, unknown>)
      .filter((item) => typeof item.objectKey === 'string' && item.objectKey.trim());
    return Promise.all(rows.map(async (item) => ({
      title: String(item.title ?? '演示视频').slice(0, 60),
      subtitle: String(item.subtitle ?? '').slice(0, 80),
      description: String(item.description ?? '').slice(0, 160),
      badge: String(item.badge ?? '').slice(0, 20),
      url: await this.storage.createDownloadUrl(String(item.objectKey).trim()),
    })));
  }

  /** 站点品牌信息。 */
  async siteBrand() {
    const setting = await this.prisma.configSetting.findUnique({ where: { key: 'site.brand' } });
    const configured = toRecord(setting?.value) ?? {};
    const seo = toRecord(configured.seo);
    return {
      siteName: asString(configured.siteName) ?? '文转视',
      logo: asString(configured.logo) ?? null,
      domain: asString(configured.domain) ?? null,
      footer: asString(configured.footer) ?? '© 文转视 · 公众号文章一键转视频',
      themeColor: asString(configured.themeColor) ?? '#6d5efc',
      seo: seo ?? {
        title: '文转视 - 公众号文章转视频',
        description: '把公众号文章改写为口播稿，自动生成配音、分镜与成片。',
        keywords: '文转视,公众号转视频,口播稿,分镜,AI 视频',
      },
    };
  }

  /** 服务条款与隐私政策：后台 ConfigSetting 优先，未配置时返回内置 Markdown。 */
  async legalDocs(): Promise<Record<'terms' | 'privacy', LegalDoc>> {
    const [terms, privacy] = await Promise.all([
      this.legalDoc('terms'),
      this.legalDoc('privacy'),
    ]);
    return { terms, privacy };
  }

  private async legalDoc(type: 'terms' | 'privacy'): Promise<LegalDoc> {
    const fallback = LEGAL_DEFAULTS[type];
    const setting = await this.prisma.configSetting.findUnique({ where: { key: `site.${type}` } });
    const configured = toRecord(setting?.value);
    return {
      title: fallback.title,
      markdown: asString(configured?.markdown) ?? fallback.markdown,
      updatedAt: asString(configured?.updatedAt) ?? fallback.updatedAt,
    };
  }

  health(): { ok: true; service: string; timestamp: string } {
    return { ok: true, service: 'public-cms', timestamp: new Date().toISOString() };
  }

  private async defaultFaq(): Promise<FaqItem[]> {
    const plans = await this.prisma.plan.findMany({
      where: { status: 'PUBLISHED' },
      include: { tiers: { where: { isDefault: true }, include: { prices: true } } },
    });
    const monthlyPrices = plans.flatMap((plan) =>
      plan.tiers.flatMap((tier) =>
        tier.prices
          .filter((price) => price.period === 'MONTHLY')
          .map((price) => price.amountCny),
      ),
    );
    const lowest = monthlyPrices.length > 0 ? Math.min(...monthlyPrices) : null;
    const priceText =
      lowest !== null
        ? `当前公开套餐最低 ${lowest / 100} 元/月，具体权益与价格以套餐页展示为准。`
        : '具体价格与权益以套餐页展示为准。';

    return [
      {
        question: '如何导入文章？',
        answer:
          '可以在新建项目时粘贴文章正文，也可以选择「从链接导入」自动抓取网页标题与正文。部分公众号文章有反爬限制，无法保证全部抓取成功；抓取失败时会给出提示，此时请手动复制正文粘贴导入。单篇正文上限 2 万字。',
      },
      {
        question: '积分是怎么扣的？',
        answer: `新用户注册赠送 3000 积分，有效期 30 天。文章解析、脚本生成、配音、分镜与渲染按任务实际消耗扣费，失败平台故障不扣费。${priceText}`,
      },
      {
        question: '配音可以先试听吗？',
        answer:
          '可以。正式配音前可输入一小段文字试听音色，试听固定消耗 5 积分；确认满意后再生成整篇配音，正式配音按字数计费，失败会按规则退回积分。',
      },
      {
        question: '分镜可以手动调整吗？',
        answer:
          '可以。口播稿与音频生成后会自动规划分镜，单个项目最多 60 个镜头。你可以逐镜头编辑口播文案、起止时间、画面主体、动作与屏幕文字，确认后进入渲染。',
      },
      {
        question: '成片如何导出？',
        answer:
          '渲染完成后可在项目导出页下载 MP4 成片，同时可导出 SRT 字幕、脚本 Markdown、分镜表格和项目清单 Manifest；封面静帧提供临时签名链接。导出文件链接为临时链接，过期后请重新打开导出页获取。',
      },
      {
        question: '账号与数据安全说明？',
        answer:
          '使用邮箱注册登录，忘记密码可通过邮箱重置。删除素材或项目为软删除，30 天后才会物理清理；清理任务可在数据删除记录中查看。请确认你有权使用所导入的文章和上传的素材。',
      },
    ];
  }
}
