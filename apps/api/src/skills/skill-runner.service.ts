import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { spawn } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, basename } from 'node:path';

/**
 * 最小 Skill Runner —— 「小黑屋」。
 *
 * 三条硬规则（对应产品设计）：
 *   1. 不给钥匙：子进程环境只保留白名单变量，项目 .env 里的 OSS/模型/DB 密钥一律不注入。
 *   2. 不给网：本层靠「无敏感 env + 隔离目录 + 后续容器层 network=none」实现；
 *      容器化后由 --network=none 兜底（见 README / 部署脚本）。
 *   3. 用完就拆：每次运行在独立临时目录进行，无论成败 finally 里 rm 掉。
 *
 * 本实现是第一阶段「效果验证」：本地裸进程隔离，证明 skill 能被统一调度并出片。
 * 生产部署时把 runInSandbox 的 spawn 换成 docker run（同一入参/出参契约不变）。
 */

/** skill 清单：声明它能干什么、吃什么参数。将来由管理后台上传，现在内置一个做验证。 */
export interface SkillManifest {
  code: string;
  version: string;
  /** 用途说明：给规划模型判断"这段文案该用哪个 skill"，避免全选同一个 */
  description?: string;
  /** 渲染脚本入口，相对 skill 根目录 */
  entry: string;
  /** 模板文件，相对 skill 根目录 */
  template: string;
  /** 该 skill 接受的输入参数名（用于校验，防止乱传） */
  inputs: string[];
  /** 每个参数的含义与类型，给规划模型读的「说明书」（对应 SKILL.md 的能力声明） */
  inputDocs?: Record<string, string>;
  /** 模板里 CFG 对象的变量名，Runner 用它定位并注入数据 */
  configVar?: string;
  /** 需要 Runner 用渲染参数强制覆盖的 CFG 键（如电影感模板的 W/H/DUR） */
  autoCfg?: string[];
  /** 默认渲染参数 */
  defaults?: { durationSec?: number; fps?: number; width?: number; height?: number };
}

export interface RunSkillInput {
  skillCode: string;
  /** 注入模板的数据，如 { title, data:[{label,value}], note } */
  inputs: Record<string, unknown>;
  /** 覆盖默认渲染参数 */
  render?: { durationSec?: number; fps?: number; width?: number; height?: number };
  /** workspaceId，用于产物隔离区命名 */
  workspaceId: string;
}

export interface RunSkillResult {
  ok: boolean;
  /** 成片绝对路径（隔离区内） */
  outputPath?: string;
  /** 给 agent / 上层解析的结构化结果（来自渲染器 --json） */
  report?: Record<string, unknown>;
  /** agent 可读的错误与告警 */
  warnings: string[];
  error?: string;
  durationMs: number;
}

/**
 * 内置 skill 注册表 —— 与 wx4766/html-to-video 仓库 assets/templates/*.html 一一对应。
 * 每个模板单文件自包含，Runner 会把整个 assets 目录拷进隔离区，保证 themes.js / lib/*.js 不 404。
 */
const ENTRY = 'scripts/render-video-seek.js';
const STANDARD_DEFAULTS = { durationSec: 6, fps: 24, width: 1080, height: 1920 };

const BUILTIN_SKILLS: Record<string, SkillManifest> = {
  /** 整片叙事：多镜头 explainer 模板，镜头内部逐帧动画，跟口播时间轴对齐。 */
  'narrative.explainer': {
    code: 'narrative.explainer',
    description: '整片多镜头解说卡（含要点/条形/计数），仅在需要一镜内讲多个并列信息且没有更专门 skill 时才用；单镜一般不选它。',
    version: '2.1.0',
    entry: ENTRY,
    template: 'assets/templates/explainer.html',
    inputs: ['story', 'theme', 'kicker', 'lines', 'lead', 'tail', 'camera', 'dur'],
    inputDocs: {
      story: '镜头数组，每项 {kind,dur,...kind对应字段}，顺序与口播时间轴一致；整片叙事必须填这个',
      theme: '配色 midnight / paper / neon',
      kicker: '片头小标签，字符串',
      lines: '无 story 时的逐句解说数组，每项 {text,start,end}',
      lead: '片头留白秒数，数字',
      tail: '片尾留白秒数，数字',
      camera: '镜头语言字符串，如 dolly in, 6s, slow',
      dur: '整片时长秒数（系统自动填）',
    },
    configVar: 'CFG',
    defaults: STANDARD_DEFAULTS,
  },
  'layout.title_card': {
    code: 'layout.title_card',
    description: '开场/引入/抛出一个大主题时用：把主题拆成几行大字逐行弹出。整片最多用 1-2 次（开头和转折），不要每段都用它。',
    version: '2.1.0', entry: ENTRY, template: 'assets/templates/title-card.html',
    inputs: ['theme', 'kicker', 'title', 'sub', 'tag', 'camera', 'dur'],
    inputDocs: {
      theme: '配色 midnight / paper / neon', kicker: '顶部小标签，可空字符串',
      title: '主标题【必须是字符串数组，一行一项，如 ["把代码","变成画面"]】，每行 ≤8 字，逐字弹入',
      sub: '副标题，单字符串，建议 ≤30 字',
      tag: '角落角标，短字符串', camera: '镜头语言字符串，如 "dolly in, 6s, slow"，可空',
      dur: '时长秒数（系统自动填）',
    },
    configVar: 'CFG', defaults: { ...STANDARD_DEFAULTS, durationSec: 6 },
  },
  'data_chart.bar_chart': {
    code: 'data_chart.bar_chart',
    description: '台词里有多个数字/金额/数量需要横向对比时用（如几个客户各赚多少、几家公司的预算）。数据条从 0 增长。',
    version: '2.1.0', entry: ENTRY, template: 'assets/templates/bar-chart.html',
    inputs: ['theme', 'title', 'sub', 'unit', 'data', 'note', 'dur'],
    inputDocs: {
      theme: '配色 midnight / paper / neon', title: '图表标题，20 字以内', sub: '副标题/说明',
      unit: '数值单位后缀，如 万元、%、个', data: '数据数组，每项 {label,value}，2-8 项，按数值从大到小',
      note: '数据来源或脚注', dur: '时长秒数（系统自动填）',
    },
    configVar: 'CFG', defaults: STANDARD_DEFAULTS,
  },
  'data_chart.line_chart': {
    code: 'data_chart.line_chart',
    description: '台词强调随时间变化的趋势（逐年增长/半年走势/先降后升）时用，画一条随时间爬升的折线。',
    version: '2.1.0', entry: ENTRY, template: 'assets/templates/line-chart.html',
    inputs: ['theme', 'title', 'sub', 'x', 'y', 'yTicks', 'note', 'dur'],
    inputDocs: {
      theme: '配色 midnight / paper / neon', title: '图表标题', sub: '副标题',
      x: '横轴标签数组，如 ["2019","2020"]', y: '与 x 等长的数值数组',
      yTicks: '纵轴刻度数量，数字，如 4', note: '脚注', dur: '时长秒数（系统自动填）',
    },
    configVar: 'CFG', defaults: { ...STANDARD_DEFAULTS, durationSec: 8 },
  },
  'data_chart.number_counter': {
    code: 'data_chart.number_counter',
    description: '台词聚焦一个关键数字（赚了5万块、1000亿预算、30万美元一辆）时用，一个大数字滚动到目标值并带进度条。',
    version: '2.1.0', entry: ENTRY, template: 'assets/templates/number-counter.html',
    inputs: ['theme', 'label', 'value', 'unit', 'prefix', 'decimals', 'delta', 'foot', 'barRatio', 'dur'],
    inputDocs: {
      theme: '配色 midnight / paper / neon', label: '指标名称', value: '目标数字（数字类型）',
      unit: '单位，如 亿、%', prefix: '数字前缀，如 ¥，不要就空字符串', decimals: '小数位数，数字',
      delta: '涨跌标签【对象 {text:"+18%", up:true|false}】，不需要就不要传这个键', foot: '脚注', barRatio: '底部进度条比例 0-1',
      dur: '时长秒数（系统自动填）',
    },
    configVar: 'CFG', defaults: { ...STANDARD_DEFAULTS, durationSec: 7 },
  },
  'layout.chapter_card': {
    code: 'layout.chapter_card',
    description: '内容进入一个新章节/新阶段（第一步、第二部分、另一个话题）时用，大号章节序号+标题。',
    version: '2.1.0', entry: ENTRY, template: 'assets/templates/chapter-card.html',
    inputs: ['theme', 'kicker', 'num', 'title', 'sub', 'total', 'index', 'dur'],
    inputDocs: {
      theme: '配色', kicker: '顶部小标签，可空', num: '大号章节序号，字符串如 "02"',
      title: '章节标题【必须是字符串数组，一行一项，如 ["从纸","到屏幕"]】',
      sub: '副标题，单字符串', total: '总章节数，数字', index: '当前章节，数字（从 1 起）',
      dur: '时长秒数（系统自动填）',
    },
    configVar: 'CFG', defaults: { ...STANDARD_DEFAULTS, durationSec: 4 },
  },
  'layout.compare': {
    code: 'layout.compare',
    description: '台词做新旧/前后/两方对比（以前纸质本 vs 现在系统、人工 vs AI）时用，左右两栏对照+结论条。',
    version: '2.1.0', entry: ENTRY, template: 'assets/templates/compare.html',
    inputs: ['theme', 'kicker', 'title', 'left', 'right', 'verdict', 'dur'],
    inputDocs: {
      theme: '配色', kicker: '顶部小标签', title: '对比标题，单字符串',
      left: '左侧对象【结构 {label,tone:"bad|good",metric:"42s",metricLabel:"全量构建",items:[字符串,...]}】',
      right: '右侧对象，结构同 left，tone 用 good',
      verdict: '结论条文案，单字符串', dur: '时长秒数（系统自动填）',
    },
    configVar: 'CFG', defaults: { ...STANDARD_DEFAULTS, durationSec: 7 },
  },
  'layout.flow_steps': {
    code: 'layout.flow_steps',
    description: '台词讲步骤/流程/操作顺序（先做什么再做什么、理解需求→出方案→写代码）时用，步骤依次点亮。',
    version: '2.1.0', entry: ENTRY, template: 'assets/templates/flow-steps.html',
    inputs: ['theme', 'kicker', 'title', 'steps', 'note', 'dur'],
    inputDocs: {
      theme: '配色', kicker: '顶部小标签', title: '流程标题',
      steps: '步骤数组，每项 {title,desc}，2-5 步，依次点亮', note: '底部提示',
      dur: '时长秒数（系统自动填）',
    },
    configVar: 'CFG', defaults: { ...STANDARD_DEFAULTS, durationSec: 7 },
  },
  'layout.subtitle_card': {
    code: 'layout.subtitle_card',
    description: '一段纯讲述、逐句字幕跟读、没有明确图形信息时用，按时间逐句显示字幕。',
    version: '2.1.0', entry: ENTRY, template: 'assets/templates/subtitle-card.html',
    inputs: ['theme', 'chapter', 'lines', 'dur'],
    inputDocs: {
      theme: '配色', chapter: '章节名',
      lines: '逐句字幕【数组，每项 {start:秒数,end:秒数,text:文案}】，start/end 必须覆盖全片时长',
      dur: '时长秒数（系统自动填）',
    },
    configVar: 'CFG', defaults: { ...STANDARD_DEFAULTS, durationSec: 8 },
  },
  'layout.vertical_subtitle': {
    code: 'layout.vertical_subtitle',
    description: '竖屏口播金句/观点输出，适合逐句强调关键词（用**高亮**），带话题标签和账号署名。',
    version: '2.1.0', entry: ENTRY, template: 'assets/templates/vertical-subtitle.html',
    inputs: ['theme', 'tag', 'handle', 'lines', 'dur'],
    inputDocs: {
      theme: '配色', tag: '顶部标签如 #话题', handle: '账号名/署名如 @名字',
      lines: '逐句字幕【数组，每项 {start:秒数,end:秒数,text:文案}】，text 里用 **关键词** 标出要高亮的词',
      dur: '时长秒数（系统自动填）',
    },
    configVar: 'CFG', defaults: { ...STANDARD_DEFAULTS, durationSec: 8 },
  },
  'layout.quote_card': {
    code: 'layout.quote_card',
    description: '台词引用了某个人说的话/一句观点/金句（医生说、老板说、他一脸傲娇地说）时用，引言卡片+署名。',
    version: '2.1.0', entry: ENTRY, template: 'assets/templates/quote-card.html',
    inputs: ['theme', 'quote', 'author', 'role', 'source', 'camera', 'dur'],
    inputDocs: {
      theme: '配色', quote: '引言正文【必须是字符串数组，一行一项，如 ["写作是", "把一个人叫出来"]】',
      author: '作者', role: '作者身份', source: '出处，可空字符串',
      camera: '镜头语言字符串，如 "dolly in, 7s, slow"，可空', dur: '时长秒数（系统自动填）',
    },
    configVar: 'CFG', defaults: { ...STANDARD_DEFAULTS, durationSec: 7 },
  },
  'layout.timeline': {
    code: 'layout.timeline',
    description: '台词按时间点/日期串联事件（上半年、去年、2024年发生了什么）时用，时间轴节点依次出现。',
    version: '2.1.0', entry: ENTRY, template: 'assets/templates/timeline.html',
    inputs: ['theme', 'title', 'sub', 'items', 'dur'],
    inputDocs: {
      theme: '配色', title: '时间线标题', sub: '副标题',
      items: '节点【数组，每项 {date:"2026.03",title:"立项",desc:"说明"}】，注意字段名是 date 不是 time，3-6 条最好看',
      dur: '时长秒数（系统自动填）',
    },
    configVar: 'CFG', defaults: { ...STANDARD_DEFAULTS, durationSec: 7 },
  },
  'layout.vertical_card': {
    code: 'layout.vertical_card',
    description: '竖屏强调一个大标题+一个大数字（指标展示、核心结论）时用，大字标题+数字卡。',
    version: '2.1.0', entry: ENTRY, template: 'assets/templates/vertical-card.html',
    inputs: ['theme', 'kicker', 'title', 'sub', 'label', 'value', 'unit', 'decimals', 'foot', 'dur'],
    inputDocs: {
      theme: '配色', kicker: '顶部小标签', title: '大字标题【必须是字符串数组，一行一项，1-3 行】',
      sub: '副标题，单字符串', label: '数字指标名', value: '大数字（数字类型）',
      unit: '单位', decimals: '小数位数', foot: '脚注', dur: '时长秒数（系统自动填）',
    },
    configVar: 'CFG', defaults: STANDARD_DEFAULTS,
  },
  'layout.ui_showcase': {
    code: 'layout.ui_showcase',
    description: '台词展示一个网站/App/软件界面/产品（豆包手搓的网页、预约系统、某个平台）时用，画一个浏览器窗口+聚光标注。',
    version: '2.1.0', entry: ENTRY, template: 'assets/templates/ui-showcase.html',
    inputs: ['theme', 'brand', 'url', 'badge', 'title', 'shot', 'spots', 'dur'],
    inputDocs: {
      theme: '配色', brand: '品牌名', url: '网址文本', badge: '角标文案', title: '演示标题',
      shot: '截图，可 null（画抽象界面）',
      spots: '聚光标注【数组，每项 {x:0-1,y:0-1,w:0-1,h:0-1,label:"标题",note:"说明"}】，坐标是相对窗口比例',
      dur: '时长秒数（系统自动填）',
    },
    configVar: 'CFG', defaults: { ...STANDARD_DEFAULTS, durationSec: 8 },
  },
  'cinematic.program_film': {
    code: 'cinematic.program_film',
    description: '纯氛围/情绪片头片尾、无具体信息要讲时用（线框到实体的电影感）。信息讲解镜头不要选它。',
    version: '2.1.0', entry: ENTRY, template: 'assets/templates/program-film.html',
    inputs: ['seed', 'sky', 'wireUntil', 'story'],
    inputDocs: {
      seed: '随机种子，数字',
      sky: '光线关键帧数组，如 [[0,"golden"],[1,"night"]]', wireUntil: '线框阶段结束比例 0-1',
      story: '镜头数组，可空；每项 {kind,dur,...}',
    },
    configVar: 'CFG', autoCfg: ['W', 'H', 'DUR'], defaults: { ...STANDARD_DEFAULTS, durationSec: 20 },
  },
  'cinematic.lighthouse': {
    code: 'cinematic.lighthouse',
    version: '2.1.0', entry: ENTRY, template: 'assets/templates/lighthouse.html',
    inputs: ['seed'],
    inputDocs: {
      seed: '随机种子，数字；41 秒 / 7 镜的实体世界短片',
    },
    configVar: 'CFG', autoCfg: ['W', 'H', 'DUR'], defaults: { ...STANDARD_DEFAULTS, durationSec: 41 },
  },
  'cinematic.wire_film': {
    code: 'cinematic.wire_film',
    version: '2.1.0', entry: ENTRY, template: 'assets/templates/wire-film.html',
    inputs: [],
    inputDocs: {},
    configVar: 'CFG', autoCfg: ['W', 'H', 'DUR'], defaults: { ...STANDARD_DEFAULTS, durationSec: 4.6 },
  },
};

/** 子进程允许的环境变量白名单 —— 「不给钥匙」的核心。 */
const ENV_ALLOWLIST = ['PATH', 'SystemRoot', 'TEMP', 'TMP', 'NODE_PATH', 'FFMPEG', 'WINDIR', 'ComSpec'];

@Injectable()
export class SkillRunnerService {
  private readonly logger = new Logger(SkillRunnerService.name);

  constructor(private readonly config: ConfigService) {}

  listSkills(): SkillManifest[] {
    return Object.values(BUILTIN_SKILLS);
  }

  getSkill(code: string): SkillManifest | undefined {
    return BUILTIN_SKILLS[code];
  }

  /** skill 根目录：由配置指定，默认项目内的 skills/html-to-video */
  private skillRoot(): string {
    const configured = this.config.get<string>('skillPackRoot');
    return configured?.trim()
      ? resolve(configured)
      : resolve(process.cwd(), '../../skills/html-to-video');
  }

  /** 产物隔离区根目录 */
  private quarantineRoot(): string {
    const configured = this.config.get<string>('skillQuarantineRoot');
    return configured?.trim()
      ? resolve(configured)
      : resolve(process.cwd(), '../../output/skill-quarantine');
  }

  /**
   * 把 inputs 注入模板 CFG。做法是复制模板到隔离目录后，替换 `const CFG = {...};` 整块。
   * 只接受 manifest 声明过的键，逐个做类型校验，避免注入任意 JS。
   */
  private async renderTemplateWithInputs(
    skill: SkillManifest,
    inputs: Record<string, unknown>,
    workDir: string,
    autoValues: Record<string, unknown> = {},
  ): Promise<string> {
    const src = resolve(this.skillRoot(), skill.template);
    const html = await readFile(src, 'utf8');

    // dur 由 Runner 统一注入；W/H/DUR 等由 autoCfg 声明，均不算「乱传」
    const allowed = new Set([...skill.inputs, 'dur', ...(skill.autoCfg ?? [])]);
    const unknown = Object.keys(inputs).filter((k) => !allowed.has(k));
    if (unknown.length) {
      throw new Error(`skill ${skill.code} 不接受参数：${unknown.join(', ')}`);
    }

    // 只合并声明过的键，值序列化为 JSON（天然防 JS 注入）
    const cfg: Record<string, unknown> = {};
    for (const key of skill.inputs) {
      if (Object.prototype.hasOwnProperty.call(inputs, key)) cfg[key] = inputs[key];
    }
    // 系统同步字段：画布尺寸与时长必须和渲染器的 --width/--height/--duration 一致，
    // 否则电影感模板内部用 CFG.W/CFG.DUR 建世界，跟 viewport 对不上会变形或提前定格。
    for (const key of skill.autoCfg ?? []) {
      if (autoValues[key] !== undefined) cfg[key] = autoValues[key];
    }
    const cfgJson = JSON.stringify(cfg, null, 2);

    const varName = skill.configVar ?? 'CFG';
    // 兼容 wire-film.html 那种单行 `const CFG = { W: 1920, H: 1080, DUR: 4.6 };`
    // 用「保留原对象 + Object.assign」而不是整体替换：模板自己的默认字段（sky/wireUntil/seed 等）
    // 必须留着，否则模型少填一个键画布就崩。Object.assign 紧跟定义，后续代码读到的已是合并值。
    const cfgRegex = new RegExp(`(const\\s+${varName}\\s*=\\s*\\{[\\s\\S]*?\\};)`);
    if (!cfgRegex.test(html)) {
      throw new Error(`模板里找不到 const ${varName} = {...}; 块，无法注入数据`);
    }
    const patched = html.replace(cfgRegex, `$1\nObject.assign(${varName}, ${cfgJson});`);

    const outName = `template-${Date.now()}.html`;
    // 放进 templates/ 子目录：模板内 `../lib/xxx.js` 才能按相对路径解析到同目录结构。
    const outDir = join(workDir, 'templates');
    await mkdir(outDir, { recursive: true });
    const outPath = join(outDir, outName);
    await writeFile(outPath, patched, 'utf8');
    return outPath;
  }

  /**
   * 在「小黑屋」里跑一次 skill。
   * 返回结构化的 RunSkillResult，永不抛出（错误也转成 result.error）。
   */
  async run(input: RunSkillInput): Promise<RunSkillResult> {
    const started = Date.now();
    const warnings: string[] = [];
    let workDir = '';

    try {
      const skill = this.getSkill(input.skillCode);
      if (!skill) throw new Error(`未知 skill：${input.skillCode}`);

      // ---- 规则 3：独立临时目录，用完就拆 ----
      workDir = await mkdtemp(join(tmpdir(), 'h2v-sandbox-'));
      const quarantine = this.quarantineRoot();
      const sandboxOut = join(workDir, 'out');
      const finalOut = join(quarantine, input.workspaceId);
      const { mkdir } = await import('node:fs/promises');
      await mkdir(sandboxOut, { recursive: true });
      await mkdir(finalOut, { recursive: true });

      // 渲染时长必须同步进模板 CFG.dur，否则模板内 T/DUR 变 NaN、画布渐变崩溃。
      // 调用方没显式传 dur 时，用本次渲染的 durationSec 兜底。
      const r = input.render ?? {};
      const duration = r.durationSec ?? skill.defaults?.durationSec ?? 6;
      const fps = r.fps ?? skill.defaults?.fps ?? 24;
      const width = r.width ?? skill.defaults?.width ?? 1080;
      const height = r.height ?? skill.defaults?.height ?? 1920;
      // 电影感模板用 CFG.W/H/DUR 建世界，必须和渲染器 viewport / 时长严格一致
      const autoValues: Record<string, unknown> = { W: width, H: height, DUR: duration, dur: duration };
      const inputsWithDur: Record<string, unknown> = { dur: duration, ...input.inputs };
      const templatePath = await this.renderTemplateWithInputs(skill, inputsWithDur, workDir, autoValues);
      // 模板用相对路径引依赖：themes.js 在 templates/ 同目录，motion/scenes/camera/shapes/figures
      // 在 ../lib/。按原目录结构整体拷贝，否则页面启动即报 404、__ready 永不就绪。
      const assetsSrc = resolve(this.skillRoot(), 'assets');
      await cp(resolve(assetsSrc, 'templates'), join(workDir, 'templates'), { recursive: true });
      await cp(resolve(assetsSrc, 'lib'), join(workDir, 'lib'), { recursive: true });
      // few templates reference themes from their own dir; runner writes template to workDir root,
      // so also drop a copy at root for `./themes.js`.
      const themesSrc = resolve(assetsSrc, 'templates', 'themes.js');
      if (existsSync(themesSrc)) {
        const { copyFile } = await import('node:fs/promises');
        await copyFile(themesSrc, join(workDir, basename(themesSrc)));
      }

      const outputName = `skill-${Date.now()}.mp4`;
      const outputPath = join(finalOut, outputName);

      // 整片叙事：镜头表走渲染器的 --story（addInitScript 注入），
      // 比塞进模板 CFG 更可靠 —— explainer 顶层就把 CFG.story 读走构建时间轴了。
      let extraArgs: string[] = [];
      const story = input.inputs.story;
      if (Array.isArray(story) && story.length) {
        const storyPath = join(workDir, 'story.json');
        await writeFile(storyPath, JSON.stringify(story), 'utf8');
        // 镜头 dur 之和就是整片时长，渲染器按它推进全局时间轴。
        extraArgs = [
          `--story=${storyPath}`,
          '--shot=jpeg', '--shotq=92',
          '--concurrency=auto',
          '--gop=1',
        ];
      }

      // ---- 规则 1：只给白名单环境变量，项目密钥一概不进屋 ----
      const env: Record<string, string> = {};
      for (const key of ENV_ALLOWLIST) {
        if (process.env[key] !== undefined) env[key] = process.env[key] as string;
      }
      env.FFMPEG = this.config.get<string>('ffmpegPath') ?? process.env.FFMPEG ?? 'ffmpeg';
      const skillRoot = this.skillRoot();
      env.NODE_PATH = resolve(skillRoot, 'node_modules');

      const entry = resolve(skillRoot, skill.entry);
      const args = [
        templatePath,
        `--duration=${duration}`,
        `--fps=${fps}`,
        `--width=${width}`,
        `--height=${height}`,
        `--out=${outputPath}`,
        ...extraArgs,
        '--json',
      ];

      const result = await this.runInSandbox(entry, args, env, workDir);
      warnings.push(...result.warnings);

      if (result.exitCode !== 0) {
        return {
          ok: false,
          warnings,
          error: result.stderr.slice(-2000) || `渲染进程退出码 ${result.exitCode}`,
          durationMs: Date.now() - started,
        };
      }

      const report = this.parseJsonReport(result.stdout);
      // 新版 seek 渲染器不输出 --json（它是逐帧 seek 管线，不是老式单镜导出器）。
      // 唯一可信的成功信号：进程退出码 0 且成片文件存在、非空。report 只是可选的附加信息。
      if (!existsSync(outputPath)) {
        return {
          ok: false,
          warnings,
          error: '渲染器报告成功但成片文件不存在',
          durationMs: Date.now() - started,
        };
      }
      const { stat } = await import('node:fs/promises');
      const outStat = await stat(outputPath);
      if (outStat.size < 1024) {
        return {
          ok: false,
          warnings,
          error: `成片文件过小（${outStat.size} 字节），疑似渲染失败`,
          durationMs: Date.now() - started,
        };
      }

      if (report && Array.isArray(report.warnings)) {
        warnings.push(...(report.warnings as unknown[]).map((w) => String(w)));
      }

      this.logger.log(`skill ${input.skillCode} 渲染成功：${outputPath}`);
      return { ok: true, outputPath, report: report ?? undefined, warnings, durationMs: Date.now() - started };
    } catch (e) {
      return {
        ok: false,
        warnings,
        error: (e as Error).message,
        durationMs: Date.now() - started,
      };
    } finally {
      // 用完就拆
      if (workDir) {
        await rm(workDir, { recursive: true, force: true }).catch(() => undefined);
      }
    }
  }

  /** 真正起子进程的地方。生产容器化时只替换这个方法的实现。 */
  private runInSandbox(
    entry: string,
    args: string[],
    env: Record<string, string>,
    cwd: string,
  ): Promise<{ exitCode: number; stdout: string; stderr: string; warnings: string[] }> {
    return new Promise((resolvePromise) => {
      const child = spawn(process.execPath, [entry, ...args], {
        cwd,
        env,
        windowsHide: true,
      });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (d) => (stdout += d.toString()));
      child.stderr.on('data', (d) => (stderr += d.toString()));

      // ---- 硬超时，防止 skill 跑飞 ----
      const timeoutMs = this.config.get<number>('skillRunTimeoutMs') ?? 180_000;
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        warnings.push('渲染超时，已被强制终止');
      }, timeoutMs);

      const warnings: string[] = [];
      child.on('error', (err) => {
        clearTimeout(timer);
        warnings.push(`子进程启动失败：${err.message}`);
        resolvePromise({ exitCode: -1, stdout, stderr: stderr + err.message, warnings });
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        resolvePromise({ exitCode: code ?? -1, stdout, stderr, warnings });
      });
    });
  }

  /** 渲染器 --json：stdout 只有一行结果 JSON */
  private parseJsonReport(stdout: string): Record<string, unknown> | null {
    const lines = stdout
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      try {
        const obj = JSON.parse(lines[i]);
        if (obj && typeof obj === 'object') return obj as Record<string, unknown>;
      } catch {
        /* 继续往前找 */
      }
    }
    return null;
  }
}
