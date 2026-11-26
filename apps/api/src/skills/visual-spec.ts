import { VisualSpec } from '@app/contracts';

/** 与叙事模板一致的语义图标白名单；填错等于没填，会在落库前纠正。 */
export const ICON_WHITELIST = [
  'check', 'cross', 'plus', 'arrowRight', 'arrowUp', 'star', 'heart', 'bolt', 'cloud', 'code',
  'database', 'server', 'lock', 'shield', 'rocket', 'bulb', 'clock', 'calendar', 'chart', 'trend',
  'pie', 'mail', 'phone', 'user', 'users', 'play', 'pause', 'download', 'upload', 'search', 'filter',
  'trash', 'edit', 'link', 'globe', 'wifi', 'battery', 'camera', 'mic', 'image', 'folder', 'file',
  'tag', 'flag', 'home', 'chat', 'bell', 'eye', 'fire', 'leaf', 'target', 'trophy', 'cpu', 'robot',
  'layers', 'pin', 'brush', 'book', 'wand', 'cart', 'car', 'money', 'gift', 'gear',
];

const NUMBER_PATTERN = /(?:[0-9０-９]+(?:\.[0-9]+)?|[一二三四五六七八九十百千万亿两]+)\s*(?:亿美元|亿|万|千|百|美元|元|%|％|倍|个|辆|台|人|家|次|年|月|天|小时|分钟|公里|米|块)/g;
const BARE_NUMBER_PATTERN = /(?<![0-9])[0-9]{2,}(?![0-9])/g;

/** 抽出台词里真实出现过的数字，作为 Skill 参数的唯一合法来源。 */
export function extractSpokenNumbers(text: string): string[] {
  const source = String(text ?? '');
  const found = new Set<string>();
  for (const pattern of [NUMBER_PATTERN, BARE_NUMBER_PATTERN]) {
    pattern.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(source))) found.add(match[0].replace(/\s+/g, ''));
  }
  return Array.from(found);
}

/** 递归收集 inputs 里的数字；0/1/2 这类结构值不算「编造数字」。 */
function collectNumbers(value: unknown, out: string[]): void {
  if (typeof value === 'number' && Number.isFinite(value)) {
    if (Math.abs(value) >= 10 || Number.isInteger(value) === false) out.push(String(value));
    return;
  }
  if (typeof value === 'string') {
    const numeric = value.match(/\d+(?:\.\d+)?/g) ?? [];
    for (const n of numeric) if (Number(n) >= 10) out.push(n);
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item) => collectNumbers(item, out));
    return;
  }
  if (value && typeof value === 'object') {
    Object.values(value).forEach((item) => collectNumbers(item, out));
  }
}

/**
 * 数字 grounding：Skill 参数里 >=10 的数字必须能在口播中找到。
 * 找不到时返回 ungrounded，QC 会扣分，规划阶段也会写进 reason 留痕。
 */
export function auditSkillNumbers(inputs: unknown, scriptText: string): {
  grounded: boolean;
  ungrounded: string[];
  spoken: string[];
} {
  const spoken = extractSpokenNumbers(scriptText);
  // 「一次」「一台」这类纯中文数量词剥掉非数字后是空串，
  // 空串能被任何数字 includes，会把所有编造数字误判为有来源。必须先过滤掉。
  const spokenDigits = spoken.map((s) => s.replace(/[^\d.]/g, '')).filter(Boolean);
  const numbers: string[] = [];
  collectNumbers(inputs, numbers);
  const ungrounded = Array.from(new Set(numbers.filter((n) => {
    const plain = n.replace(/\.0+$/, '');
    return !String(scriptText).includes(n)
      && !spokenDigits.some((digits) => plain.includes(digits) || digits.includes(plain));
  })));
  return { grounded: ungrounded.length === 0, ungrounded, spoken };
}

const KEYWORD_ICONS: Array<[RegExp, string]> = [
  [/车|法拉利|汽车|轿/, 'car'],
  [/钱|美元|预算|元|价格|成本|财富/, 'money'],
  [/增长|上涨|提升|趋势/, 'trend'],
  [/奖|冠军|第一|赢/, 'trophy'],
  [/人|用户|网友|人群|团队/, 'users'],
  [/时间|年份|时刻|分钟/, 'clock'],
  [/代码|程序|开发|网站/, 'code'],
  [/服务器|云|部署/, 'server'],
  [/安全|锁|加密/, 'lock'],
  [/难|累|快|速度/, 'bolt'],
];

function pickIcon(text: string): string {
  for (const [pattern, icon] of KEYWORD_ICONS) if (pattern.test(text)) return icon;
  return '';
}

export interface GroundedVisual {
  spec: VisualSpec;
  numbers: string[];
  anchorOk: boolean;
}

/**
 * 把模型给的画面契约「接地」到这句口播：
 * - anchor 必须是原文连续子串，否则按主体/强调词/台词开头依次兜底；
 * - icon 必须在白名单内，否则按关键词映射；
 * - 数字从台词抽取，供 Skill 参数和 QC 使用。
 */
export function groundVisualSpec(raw: unknown, scriptText: string): GroundedVisual {
  const input = (raw ?? {}) as Partial<VisualSpec>;
  const text = String(scriptText ?? '').trim();
  const clean = (v: unknown) => String(v ?? '').trim().slice(0, 120);

  let anchor = clean(input.anchor);
  let anchorOk = Boolean(anchor && text.includes(anchor));
  if (!anchorOk) {
    const candidates = [
      clean(input.subject),
      clean(input.emphasis),
      clean(input.data),
      ...clean(input.action).split(/[，,。；;：:\s]+/),
    ].filter((c) => c.length >= 2 && c.length <= 12 && text.includes(c));
    anchor = candidates[0] ?? Array.from(text.replace(/^[，。！？、\s]+/, '')).slice(0, 4).join('');
    anchorOk = Boolean(anchor && text.includes(anchor));
  }

  const rawIcon = clean(input.icon);
  const icon = ICON_WHITELIST.includes(rawIcon)
    ? rawIcon
    : pickIcon([clean(input.subject), clean(input.action), text].filter(Boolean).join(' '));

  return {
    spec: {
      subject: clean(input.subject),
      action: clean(input.action),
      data: clean(input.data),
      relation: clean(input.relation),
      emphasis: clean(input.emphasis),
      anchor,
      icon,
      reason: clean(input.reason),
    },
    numbers: extractSpokenNumbers(text),
    anchorOk,
  };
}

export interface DiversityPlan {
  id: string;
  skillCode: string;
  reason: string;
  inputs?: Record<string, unknown>;
  visualSpec?: VisualSpec | Record<string, unknown>;
  confidence?: number;
  anchorOk?: boolean;
  numberGrounding?: boolean;
  adjusted?: boolean;
}

function fallbackSkill(content: string, avoid: string): string {
  const rules: Array<[RegExp, string]> = [
    [/点击|每点一次|一辆一辆|一个个|越点越多|累加/, 'data_chart.number_counter'],
    [/首先|然后|最后|步骤|流程|第一步/, 'layout.flow_steps'],
    [/对比|相反|而[^。]{0,12}却|另一边|区别/, 'layout.compare'],
    [/时间线|历程|年份|年代|后来/, 'layout.timeline'],
    [/他说|表示|引用|说过|一句话/, 'layout.quote_card'],
    [/亿|万|美元|元|%|倍|[0-9]{2,}/, 'data_chart.bar_chart'],
  ];
  for (const [pattern, code] of rules) if (pattern.test(content) && code !== avoid) return code;
  return 'layout.vertical_subtitle' === avoid ? 'data_chart.bar_chart' : 'layout.vertical_subtitle';
}

/**
 * 相邻镜头 Skill 多样性：同一 Skill 连续不超过 2 镜，
 * 同一参数组合不重复，一次性卡片（标题/金句）整片占比受限。
 */
export function diversifyPlans(
  plans: DiversityPlan[],
  contents: string[],
): DiversityPlan[] {
  const result: DiversityPlan[] = [];
  const recentSignatures: string[] = [];
  let streak = 0;
  let oneShotCount = 0;
  const ONE_SHOT = new Set(['layout.title_card', 'layout.quote_card']);

  for (let i = 0; i < plans.length; i += 1) {
    const plan = { ...plans[i] };
    const content = contents[i] ?? '';
    const signature = `${plan.skillCode}:${JSON.stringify(plan.inputs ?? {})}`;
    const repeatedSignature = recentSignatures.includes(signature);
    const tooManyOneShot = ONE_SHOT.has(plan.skillCode) && oneShotCount >= Math.max(1, Math.floor(plans.length / 6));

    if (streak >= 2 || repeatedSignature || tooManyOneShot) {
      // 🔴 要避开的是「上一镜最终用的 Skill」，不是模型这一镜原本给的 code，
      // 否则替换后仍然和前两镜一样，等于没约束。
      const previousFinal = result.length > 0 ? result[result.length - 1].skillCode : '';
      let alternate = fallbackSkill(content, previousFinal || plan.skillCode);
      if (alternate === previousFinal || alternate === plan.skillCode) {
        alternate = [
          'data_chart.bar_chart', 'layout.compare', 'layout.flow_steps',
          'layout.timeline', 'layout.vertical_subtitle', 'data_chart.number_counter',
        ].find((code) => code !== previousFinal && code !== plan.skillCode) ?? 'layout.subtitle_card';
      }
      if (alternate !== plan.skillCode) {
        plan.skillCode = alternate;
        plan.reason = `${plan.reason}（为避免相邻画面雷同，改为更贴合本句的呈现方式）`.slice(0, 300);
        plan.adjusted = true;
      }
    }

    const nextSignature = `${plan.skillCode}:${JSON.stringify(plan.inputs ?? {})}`;
    streak = result.length > 0 && result[result.length - 1].skillCode === plan.skillCode ? streak + 1 : 1;
    if (ONE_SHOT.has(plan.skillCode)) oneShotCount += 1;
    recentSignatures.push(nextSignature);
    if (recentSignatures.length > 4) recentSignatures.shift();
    result.push(plan);
  }
  return result;
}
