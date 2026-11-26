import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  ArticleAnalysis,
  ScriptDraft,
  StoryboardDraft,
  SkillPlan,
  NarrativePlan,
  articleAnalysisSchema,
  narrativePlanSchema,
  scriptDraftSchema,
  skillPlanSchema,
  storyboardDraftSchema,
  validateStoryboardTimeline,
} from '@app/contracts';
import { AppError, ErrorCode } from '../common/errors';
import { usageLimits } from '../config/defaults';
import { ModelRouterService } from './model-router.service';

export interface ModelCallContext {
  projectId?: string;
}

interface ChatCompletionResponse {
  choices?: Array<{ message?: { content?: string } }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number };
}

export interface StoryboardInput {
  scriptText: string;
  aspectRatio: '9:16' | '16:9';
  sourceSummary?: string;
}

@Injectable()
export class TextProvider {
  private readonly logger = new Logger(TextProvider.name);

  constructor(
    private readonly config: ConfigService,
    private readonly router: ModelRouterService,
  ) {}

  private async jsonCompletion<T>(
    systemPrompt: string,
    userPrompt: string,
    schema: { parse: (value: unknown) => T },
    ctx?: ModelCallContext,
  ): Promise<{ data: T; usage?: ChatCompletionResponse['usage'] }> {
    const routed = await this.router.resolve('TEXT', ctx?.projectId);
    const baseUrl = (routed?.baseUrl ?? this.config.get<string>('deepseek.baseUrl') ?? 'https://api.deepseek.com').replace(/\/$/, '');
    const apiKey = routed?.apiKey || this.config.get<string>('deepseek.apiKey') || '';
    const model = routed?.modelId ?? this.config.get<string>('deepseek.model') ?? 'deepseek-v4-pro';
    if (routed) {
      this.logger.debug(`文本模型路由：项目 ${ctx?.projectId ?? '-'} → ${routed.code} (${model})`);
    }
    if (!apiKey) {
      throw new AppError(ErrorCode.PROVIDER_ERROR, 'DEEPSEEK_API_KEY is not configured', 503);
    }

    // DeepSeek 偶发返回空 body（HTTP 200 但 JSON 是 null / 没有 choices），
    // 曾导致「Cannot read properties of null (reading 'choices')」整个任务失败。
    // 加有限重试：瞬时故障自愈，真故障仍明确报错。
    let payload: ChatCompletionResponse | null = null;
    let lastErr = '';
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        const response = await fetch(`${baseUrl}/chat/completions`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${apiKey}`,
          },
          body: JSON.stringify({
            model,
            messages: [
              { role: 'system', content: systemPrompt },
              { role: 'user', content: userPrompt },
            ],
            response_format: { type: 'json_object' },
            temperature: 0.3,
            stream: false,
          }),
        });

        if (!response.ok) {
          const detail = await response.text();
          lastErr = `HTTP ${response.status}: ${detail.slice(0, 300)}`;
          // 限流/服务端错误可重试；客户端错误直接抛出
          if (response.status < 500 && response.status !== 429) {
            throw new AppError(ErrorCode.PROVIDER_ERROR, `Text provider failed: ${response.status}`, 502);
          }
        } else {
          const text = await response.text();
          if (!text || !text.trim()) {
            lastErr = 'empty response body';
          } else {
            const parsed = JSON.parse(text) as ChatCompletionResponse | null;
            if (parsed?.choices?.[0]?.message?.content) {
              payload = parsed;
              break;
            }
            lastErr = 'no choices/content in response';
          }
        }
      } catch (error) {
        if (error instanceof AppError) throw error;
        lastErr = (error as Error).message;
      }
      if (attempt < 2) await new Promise((r) => setTimeout(r, 800 * (attempt + 1)));
    }

    if (!payload) {
      this.logger.error(`DeepSeek request failed after retries: ${lastErr}`);
      throw new AppError(ErrorCode.PROVIDER_ERROR, `Text provider failed: ${lastErr}`, 502);
    }
    const content = payload.choices?.[0]?.message?.content;
    if (!content) {
      throw new AppError(ErrorCode.PROVIDER_ERROR, 'Text provider returned empty content', 502);
    }

    let parsed: unknown;
    const cleaned = content
      .trim()
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/\s*```$/, '');
    try {
      parsed = JSON.parse(cleaned);
    } catch {
      // 推理模型偶尔在 JSON 前后夹带说明文字，尝试截取第一个 {...} 块
      const match = cleaned.match(/\{[\s\S]*\}/);
      if (!match) {
        throw new AppError(ErrorCode.PROVIDER_ERROR, 'Text provider returned invalid JSON', 502);
      }
      try {
        parsed = JSON.parse(match[0]);
      } catch {
        throw new AppError(ErrorCode.PROVIDER_ERROR, 'Text provider returned invalid JSON', 502);
      }
    }

    return { data: schema.parse(parsed), usage: payload.usage };
  }

  async analyzeArticle(input: { title: string; content: string }, ctx?: ModelCallContext): Promise<ArticleAnalysis> {
    const { data } = await this.jsonCompletion(
      [
        '你是中文内容分析助手。只输出一个 JSON 对象，不要输出解释文字、不要输出代码块。',
        'JSON 必须包含以下全部字段：',
        '{"title":字符串(文章标题),"topics":字符串数组(文章主题),"claims":[{"text":字符串(核心主张),"sourceReference":字符串或null(原文依据片段,找不到用null)}],"summary":字符串(摘要)}',
        '每个字段都必须出现，不要省略。',
      ].join('\n'),
      `标题：${input.title}\n\n正文：${input.content.slice(0, 20000)}`,
      articleAnalysisSchema,
      ctx,
    );
    return data;
  }

  async generateScript(input: {
    title: string;
    content: string;
    angle?: string;
  }, ctx?: ModelCallContext): Promise<ScriptDraft> {
    const { data } = await this.jsonCompletion(
      [
        '你是公众号口播稿改编助手。只输出一个 JSON 对象，不要输出解释文字或代码块。',
        '把文章改写成适合朗读的中文口播稿。JSON 必须包含全部字段：',
        '{"angle":字符串(切入角度),"audienceQuestion":字符串(听众关心的问题),"promise":字符串(本期承诺),"estimatedDurationSec":正整数(预计朗读秒数),"paragraphs":[{"kind":"opening"或"body"或"turn"或"ending","text":字符串(口播文本),"sourceReference":字符串或null(原文依据),"markedAsModelAdded":布尔值(模型新增而非原文则为true)}]}',
        '关键主张必须标注原文依据；无法从原文映射的主张把 markedAsModelAdded 设为 true。不要编造数据。每个字段都必须出现。',
      ].join('\n'),
      `标题：${input.title}\n推荐角度：${input.angle ?? '由你判断'}\n\n正文：${input.content.slice(0, 20000)}`,
      scriptDraftSchema,
      ctx,
    );
    return data;
  }

  /**
   * Agent 规划：读文章，决定用哪个 skill、填什么参数。
   * skills 描述由 SkillRunnerService 提供（code + 参数说明书），模型只能从中选一个。
   */
  async planSkill(input: {
    title: string;
    content: string;
    skills: Array<{ code: string; description?: string; inputs: string[]; inputDocs?: Record<string, string> }>;
  }, ctx?: ModelCallContext): Promise<SkillPlan> {
    const catalog = input.skills
      .map((s) => {
        const params = s.inputs
          .filter((k) => k !== 'dur')
          .map((k) => `      "${k}": ${s.inputDocs?.[k] ?? '字符串或数字'}`)
          .join('\n');
        return `  - code: "${s.code}"\n    用途: ${s.description ?? s.code}\n    参数:\n${params}`;
      })
      .join('\n');

    const { data } = await this.jsonCompletion(
      [
        '你是视频画面规划助手。只输出一个 JSON 对象，不要解释文字、不要代码块。',
        '任务：读下面的文章，判断用哪个 skill 做一段信息图画面，并按该 skill 的参数说明填好 inputs。',
        '可用 skill（只能从中选一个 code，不要编造）：',
        catalog,
        'JSON 必须包含全部字段：',
        '{"skillCode":"从可用 skill 里选一个 code","reason":"一句话说明为什么适合用这个画面","inputs":{"按所选skill的参数填},"confidence":0到1之间的数字,"visualSpec":{"subject":"这一镜画面主体","action":"画面里发生什么动作","data":"台词里出现的数字和名称，没有就空字符串","relation":"对比/步骤/因果/累加/无","emphasis":"最该强调的一点","anchor":"2-8字、在本段正文里连续原样出现的词或短语","icon":"从白名单选一个最贴切的图标","reason":"为什么这样画才对得上这句口播"}}',
        '铁律 5：visualSpec.anchor 必须是正文里一字不差的连续子串，画面要素在念到这个词时出场；绝不能自造词。icon 只能用：check,cross,plus,arrowRight,arrowUp,star,heart,bolt,cloud,code,database,server,lock,shield,rocket,bulb,clock,calendar,chart,trend,pie,mail,phone,user,users,play,pause,download,upload,search,filter,trash,edit,link,globe,wifi,battery,camera,mic,image,folder,file,tag,flag,home,chat,bell,eye,fire,leaf,target,trophy,cpu,robot,layers,pin,brush,book,wand,cart,car,money,gift,gear。',
        '铁律 1：必须严格按每个参数的说明填类型——说明里写「数组」的就填 JSON 数组，写「对象」的填对象，写「数字」的填数字。title 若注明是字符串数组，绝不能填成一个字符串，否则模板会崩。',
        '铁律 2：inputs 里的数字必须来自文章原文，不能编造；文章没有可量化的对比数据时，data 数组也要用原文出现的名称+合理数值。区间估算值要在 note 里注明是估算。',
        '铁律 3：不要传 dur 和 W/H/DUR（由系统自动填）。',
        '铁律 4（按场景挑选，别一律用同一个）：严格按每个 skill 的「用途」匹配这段文案在讲什么。念数字选 number_counter/bar_chart，做对比选 compare，讲步骤选 flow_steps，展示网站软件选 ui_showcase，引用别人说的话选 quote_card，按时间讲选 timeline，纯开场大主题才用 title_card（一段视频里它只该出现一两次，不要每段都是它）。选错用途的画面会让观众看不懂。',
      ].join('\n'),
      `标题：${input.title}\n\n正文：${input.content.slice(0, 20000)}`,
      skillPlanSchema,
      ctx,
    );

    // 二次防线：模型可能无视"只能选一个"，这里再校验一次 code 在候选内
    const allowed = new Set(input.skills.map((s) => s.code));
    if (!allowed.has(data.skillCode)) {
      throw new AppError(ErrorCode.PROVIDER_ERROR, `模型选了不存在的 skill: ${data.skillCode}`, 502);
    }
    return data;
  }

  /**
   * 整片叙事规划：把已确认的分镜逐镜映射为 explainer 模板的镜头表。
   * 关键约束（对应用户「画面必须配合声音」铁律）：
   *   - 每镜必须选一个能逐帧推进的 kind，禁止把整镜做成静态文字卡；
   *   - 镜头顺序、数量、时长必须与输入分镜一一对应（画面跟着口播时间轴走）；
   *   - 数字、名称只能来自该镜文案，不得编造。
   */
  async planNarrative(input: {
    title: string;
    shots: Array<{
      index: number;
      scriptText: string;
      durationSec: number;
      subject: string;
      action: string;
      onScreenText?: string;
    }>;
  }, ctx?: ModelCallContext): Promise<NarrativePlan> {
    const shotLines = input.shots
      .map(
        (s) =>
          `  ${s.index}. [${s.durationSec}s] 口播:「${s.scriptText}」\n     画面主体:${s.subject} / 动作:${s.action}${s.onScreenText ? ` / 屏幕文字:${s.onScreenText}` : ''}`,
      )
      .join('\n');

    const { data } = await this.jsonCompletion(
      [
        '你是短视频画面导演。只输出一个 JSON 对象，不要解释文字、不要代码块。',
        '任务：把每个分镜口播映射成一个会自动播放动画的镜头，画面内容必须对应这一句在讲什么。',
        '',
        '镜头 kind 只能从这 5 种里选，按文案实际内容判断。铁律：画面必须把这一句的信息画出来，talk 是最低级选择：',
        '- title：开场引入/抛出一个概念。字段 title(主标题,≤12字)、sub(副标题)、foot(脚注)',
        '- talk：仅在纯情绪/感叹、完全没有可展示信息时才用，整片最多 2 个。字段 say(口播原文,≤40字)、title(小标题)、icon',
        '- points：只要文案里有并列、多个对象、多个步骤、多个原因，一律用这个。字段 title、items:[{title(≤10字),desc(≤18字),icon,anchor}]，至少 2 项。每个 item 必须填 icon，灰框绝不能空。',
        '- bars：只要文案里出现数字、金额、年份、数量、比例、排名，一律用这个，把数字画出来。字段 title、unit(单位)、data:[{label,value(数字),anchor,color(可选 bad/accent/accent2/good)}]，2-6 项，第 1 项高亮。value 必须是紧凑数字：原文"一千亿美元"填 value=1000、unit="亿美元"，绝不要展开成 100000000000 这种超长数字（画面会溢出）。',
        '- counter：文案里有「点击/每点一次/一辆一辆/一个个增加/越点越多」这类累加动作，或需要把具体物件画出来反复增加时用这个。字段 title、symbol(图标)、countFrom、countTo、step、unit、caption。例：「法拉利30万一辆，点了50下」→ symbol=car, countFrom=0, countTo=50, step=1, unit="辆", caption="每点一次 +30万美元"。画面会出现一排车，每点一次多一台并跳动计数。',
        '- outro：结尾总结/升华。字段 title、items(2-4 个关键词)、marks(2-4 个图标)、foot',
        '',
        'JSON 结构：{"shots":[{"index":序号,"kind":"...","dur":秒数,"title":...,"say":...,"items":[...],"data":[...],"symbol":...,"countTo":...,"unit":...,"foot":...,"sub":...}]}',
        '',
        '【锚点 anchor —— 画面贴合口播的关键，必须逐条填】',
        '每个 item / data 都要填 anchor：一个 2-8 字、在该镜口播里【连续原样出现】的词或短语，就是这一条画面该在念到哪个词时出现的触发点。',
        '例：口播「先把家当放进 GitHub，再租一套服务器，最后挂个门牌」，三条 items 的 anchor 依次填「家当」「服务器」「门牌」。',
        '铁律：anchor 必须是口播原文里一字不差的连续子串；顺序必须和口播先后顺序一致；同一镜内不重复。找不到就选这句中确实会念到的最短名词，绝不自造词。',
        '画面标题/要点内容与 anchor 必须是同一件事——念「服务器」时画面就讲服务器，绝不能念这个词却画另一个东西。',
        '',
        'icon/symbol 只允许这些白名单值，填错等于没填：check,cross,plus,arrowRight,arrowUp,star,heart,bolt,cloud,code,database,server,lock,shield,rocket,bulb,clock,calendar,chart,trend,pie,mail,phone,user,users,play,pause,download,upload,search,filter,trash,edit,link,globe,wifi,battery,camera,mic,image,folder,file,tag,flag,home,chat,bell,eye,fire,leaf,target,trophy,cpu,robot,layers,pin,brush,book,wand,cart,car,money,gift,gear。',
        '语义选图标：车/法拉利→car，钱/美元/预算→money，飞机/旅行→rocket，点击/玩具/网页→play，时间/年份→clock，网友/人群→users，增长→trend，奖→trophy，难/累→bolt。',
        '',
        '铁律：',
        '1. shots 数量、index、dur 必须与输入分镜完全一致，不得增删或改时长。',
        '2. 数字、名称、金额只能来自这一镜口播原文，绝对不能编造；原文没有数字就选 talk 或 points，不要硬凑 bars。',
        '3. 每一镜都要填足够内容让画面有东西可动：bars 至少 2 项，points 至少 2 项，title 必须有 title+sub。',
        '4. 不要输出 trans 字段（由系统统一加淡入转场）。',
        '5. talk 镜头整片不超过 2 个且绝不连续；有数字就必须 bars，有并列就必须 points。连续两个 talk 会被判不合格。',
        '6. 要点/数据条数量按镜头时长给：≤3秒给2项，3-5秒给3项，5-7秒给4项，>7秒给5-6项。绝不能让一个长镜头只有1-2项内容——那会画面空档。',
        '7. 同一个信息点在一镜内只出现一次，绝不要把同一句口播拆成多条重复要点；每条 items/data 必须是不同的信息。',
      ].join('\n'),
      `视频标题：${input.title}\n\n分镜口播（按时间顺序）：\n${shotLines}`,
      narrativePlanSchema,
      ctx,
    );

    // 二次校验：数量对齐 + 时长对齐 + index 对齐，防止模型漏镜导致音画错位。
    if (data.shots.length !== input.shots.length) {
      throw new AppError(
        ErrorCode.PROVIDER_ERROR,
        `叙事规划镜头数不匹配：期望 ${input.shots.length}，实际 ${data.shots.length}`,
        502,
      );
    }
    data.shots.forEach((shot, i) => {
      const expected = input.shots[i];
      if (shot.index !== expected.index) {
        throw new AppError(ErrorCode.PROVIDER_ERROR, `第 ${i + 1} 镜 index 错位`, 502);
      }
      if (Math.abs(shot.dur - expected.durationSec) > 0.15) {
        throw new AppError(ErrorCode.PROVIDER_ERROR, `第 ${shot.index} 镜时长错位，画面会与口播脱节`, 502);
      }
    });
    return data;
  }

  async generateStoryboard(input: StoryboardInput, ctx?: ModelCallContext): Promise<StoryboardDraft> {
    const { data } = await this.jsonCompletion(
      [
        '你是视频分镜规划助手。只输出一个 JSON 对象，不要输出解释文字或代码块。',
        `每个镜头表达一个动作、关系或信息点，最多 ${usageLimits.maxShotsPerProject} 镜。`,
        'JSON 必须包含全部字段：',
        '{"language":"zh-CN","aspectRatio":画幅字符串,"shots":[{"index":正整数(从1开始),"scriptText":字符串(该镜口播),"startMs":整数(起始毫秒),"endMs":整数(结束毫秒),"sourceReference":字符串或null,"audiencePoint":字符串(观众获得的信息点),"subject":字符串(画面主体),"action":字符串(动作变化),"cameraMove":字符串(镜头运动,可选),"onScreenText":字符串(屏幕文字,可选),"targetDurationMs":正整数(目标时长毫秒),"recommendedSource":"SKILL"或"BROLL"或"VIDEO_MODEL","recommendationReason":字符串(推荐理由)}]}',
        'startMs/endMs 必须连续覆盖口播时间轴，不能重叠，空档不能超过 1000ms。aspectRatio 只能是 "9:16" 或 "16:9"（竖屏填 9:16，横屏填 16:9）。',
        '画面描述要说明主体、动作变化和镜头变化，不要只做静态文字卡片。每个字段都必须出现。',
      ].join('\n'),
      `画幅：${input.aspectRatio}\n原文摘要：${input.sourceSummary ?? '无'}\n\n口播稿：${input.scriptText.slice(0, 20000)}`,
      storyboardDraftSchema,
      ctx,
    );

    validateStoryboardTimeline(data);
    return data;
  }
}
