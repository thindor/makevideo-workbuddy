import { Injectable, Logger } from '@nestjs/common';
import { NarrativePlan } from '@app/contracts';
import { TextProvider } from '../providers/text.provider';
import { SkillRunnerService } from './skill-runner.service';
import { WordStamp, dedupeWords, locatePhraseMs, normalize } from '../worker/speech-align';

export interface NarrativeRenderInput {
  projectId: string;
  workspaceId: string;
  title: string;
  width: number;
  height: number;
  fps: number;
  shots: Array<{
    index: number;
    scriptText: string;
    startMs: number;
    endMs: number;
    subject: string;
    action: string;
    onScreenText?: string;
  }>;
  /** 配音字级时间戳：把要点 anchor 定位到真实发声时刻，是画面贴合口播的唯一依据。 */
  words?: WordStamp[];
}

export interface NarrativeRenderResult {
  ok: boolean;
  outputPath?: string;
  plan?: NarrativePlan;
  error?: string;
  durationMs: number;
}

/**
 * 整片叙事：把已确认的分镜交给模型映射成 explainer 镜头表，
 * 再由 skill runner 一次渲染出带逐帧动画的画面（无声），最后交给 worker 叠口播音频。
 *
 * 这是从「静态字卡」到「画面配合声音」的关键改造：
 * 每个镜头内部由模板按时间推进元素出场，骨架 0.3s 内立起，事件按文案语义踩点。
 */
@Injectable()
export class NarrativeService {
  private readonly logger = new Logger(NarrativeService.name);

  constructor(
    private readonly text: TextProvider,
    private readonly runner: SkillRunnerService,
  ) {}

  /** 规则兜底：模型规划失败时，仍把每镜做成有动画的要点卡，绝不退回静止字卡。 */
  private fallbackPlan(input: NarrativeRenderInput): NarrativePlan {
    const shots = input.shots.map((s, i) => {
      const dur = Math.max(0.5, (s.endMs - s.startMs) / 1000);
      const parts = s.scriptText
        .split(/[，。；：！？,;:!?]/)
        .map((p) => p.trim())
        .filter((p) => p.length >= 2)
        .slice(0, 4);
      const items = parts.length >= 2
        ? parts.map((p) => ({ title: p.slice(0, 16), desc: p.slice(16, 34) || undefined }))
        : [{ title: s.subject, desc: s.scriptText.slice(0, 24) }];

      if (i === 0) {
        return { index: s.index, kind: 'title' as const, dur, title: s.subject.slice(0, 14), sub: s.scriptText.slice(0, 30), foot: input.title.slice(0, 24) };
      }
      // 规则兜底也要认得出「点击增加」：模型挂了时仍然能画出车/钱币逐个增加。
      if (/点击|每点|法拉利|一辆|一台|越点越多|逐个增加/.test(s.scriptText)) {
        const m = s.scriptText.match(/(\d+)\s*(下|次|辆|台)/);
        return {
          index: s.index, kind: 'counter' as const, dur,
          title: s.subject.slice(0, 14),
          symbol: /车|法拉利/.test(s.scriptText) ? 'car' : 'money',
          countFrom: 0,
          countTo: m ? Number(m[1]) : 8,
          step: 1,
          unit: /车|法拉利/.test(s.scriptText) ? '辆' : '次',
          caption: s.scriptText.slice(0, 22),
        };
      }
      if (i === input.shots.length - 1) {
        return { index: s.index, kind: 'outro' as const, dur, title: s.subject.slice(0, 14), items: items.slice(0, 4), foot: input.title.slice(0, 24) };
      }
      return { index: s.index, kind: 'points' as const, dur, title: s.subject.slice(0, 14), items };
    });
    return { shots };
  }

  async render(input: NarrativeRenderInput): Promise<NarrativeRenderResult> {
    const started = Date.now();
    if (!input.shots.length) return { ok: false, error: '没有可渲染的分镜', durationMs: 0 };

    let planned: NarrativePlan;
    try {
      planned = await this.text.planNarrative({
        title: input.title,
        shots: input.shots.map((s) => ({
          index: s.index,
          scriptText: s.scriptText,
          durationSec: Math.max(0.5, (s.endMs - s.startMs) / 1000),
          subject: s.subject,
          action: s.action,
          onScreenText: s.onScreenText,
        })),
      }, { projectId: input.projectId });
    } catch (error) {
      // 模型规划失败不能让整片退回静态字卡：用规则从文案切要点兜底，
      // 保证每一镜仍是有时间轴动画的 points 镜头。
      this.logger.warn(`叙事规划失败，改用规则兜底：${(error as Error).message}`);
      planned = this.fallbackPlan(input);
    }

    // 模型偶尔把要点写成纯字符串（如 ["花不完","很累"]），归一化成模板要的对象结构。
    const normalizedShots = planned.shots.map((s, shotIdx) => {
      const normalized: Record<string, unknown> = { ...s };
      if (Array.isArray(s.items)) {
        const items = s.items
          .map((it) => (typeof it === 'string' ? { title: it.slice(0, 24) } : it))
          .filter((it) => it && typeof it === 'object' && 'title' in it && String((it as { title?: unknown }).title ?? '').trim())
          .slice(0, 6) as Array<Record<string, unknown>>;
        // 图标不能靠模型自觉：非法/缺失时按语义补，杜绝模板里的灰色空框。
        normalized.items = items.map((it, i) => ({
          ...it,
          icon: inferIcon(it.icon, `${String(it.title ?? '')} ${String(it.desc ?? '')}`, i),
        }));
      }
      if (normalized.kind === 'counter') {
        const script = input.shots[shotIdx]?.scriptText ?? '';
        normalized.symbol = inferIcon(normalized.symbol, `${String(normalized.title ?? '')} ${script}`, 0);
        if (!Number.isFinite(Number(normalized.countFrom))) normalized.countFrom = 0;
        if (!Number.isFinite(Number(normalized.countTo)) || Number(normalized.countTo) <= 0) {
          const m = script.match(/(\d+)\s*(下|次|辆|台)/);
          normalized.countTo = m ? Number(m[1]) : 8;
        }
        if (!normalized.unit) normalized.unit = /车|法拉利/.test(script) ? '辆' : '次';
      }
      if (normalized.kind === 'outro' && (!Array.isArray(normalized.marks) || normalized.marks.length === 0)) {
        normalized.marks = ['star', 'trend', 'bolt'];
      }
      if (Array.isArray(s.data)) {
        normalized.data = s.data
          .filter((d) => d && Number.isFinite(Number(d.value)))
          .map((d) => {
            let value = Number(d.value);
            // 模型有时把"一千亿"展开成 10^11 超长数字导致画面文字溢出。
            // 只处理明显异常的 >=10 位数字：按 1e8 折成"亿"，避免出现 71282541125 这种串。
            if (Math.abs(value) >= 1e10) value = value / 1e8;
            return { ...d, value: Math.round(value * 100) / 100 };
          })
          .slice(0, 6);
      }
      return normalized as NarrativePlan['shots'][number];
    });

    // 镜头时长 → 需要的最少"不同画面事件"数。模板里每个要点/数据条/数字滚动都是一次事件，
    // 事件按 beatStep 间隔铺满整个镜头，既不重复也不留静止空档。
    const wantedFor = (dur: number) => dur > 8 ? 6 : dur > 6 ? 5 : dur > 4 ? 4 : dur > 2.6 ? 3 : 2;

    // 从这一镜的口播原文切出按时间推进的"节奏点"。这是保证画面不重复的核心：
    // 每个短句都是口播里真实会念到的不同信息，依次出场，跟声音对得上，绝不把同一句拆两次。
    const extractBeats = (scriptText: string, max: number): string[] => {
      const raw = (scriptText || '')
        .split(/[，。；：！？、,;:!?…—－-]/)
        .map((p) => p.trim())
        .filter((p) => p.length >= 2);
      // 一个短句太长时（>18 字）按语义连接词再切一刀，制造更多节奏点。
      const beats: string[] = [];
      for (const p of raw) {
        if (beats.length >= max) break;
        if (p.length <= 18) { beats.push(p); continue; }
        const sub = p.split(/(?<=[的了也就还而但并且那这])/)
          .map((x) => x.trim()).filter((x) => x.length >= 2);
        for (const x of sub) { if (beats.length < max) beats.push(x); }
      }
      // 兜底：切分不足时按字符长度硬切成不同片段，仍来自原文、不重复。
      if (beats.length < 2 && raw.length === 1) {
        const only = raw[0];
        if (only.length >= 6) {
          const mid = Math.floor(only.length / 2);
          beats.push(only.slice(0, mid), only.slice(mid));
        }
      }
      return beats.slice(0, max);
    };

    // 镜头类型规整 + 要点补足（一次遍历搞定）：
    // 1) title / talk 这些"信息量低"的镜头只在短镜(≤3.5s)保留，长镜一律转 points，
    //    否则模板 1.75s 出完标题后到镜头结束全程静止 —— 这正是"声音在走画面不动"的根源。
    // 2) points 镜头按口播切出足够的不同要点铺满时长。
    // 3) bars 数据条自带滚动动画，数据<2 时转 points（不编造数值）。
    let talkCount = 0;
    for (let i = 0; i < normalizedShots.length; i++) {
      const s = normalizedShots[i];
      const dur = Number(s.dur) || 3;
      const sAny = s as Record<string, unknown>;
      const scriptText = input.shots[i]?.scriptText ?? '';

      // title：仅 ≤3.5s 的短镜保留；长镜降为 points（标题保留为卡片题）。
      // 连首镜也不能例外 —— 模板 title 的动画 1.75s 就结束，长 title 必然后半段静止。
      if (s.kind === 'title' && dur > 3.5) {
        sAny.kind = 'points';
      }
      // talk：整片最多 2 个，且只能短镜；超长/超量降为 points。
      if (s.kind === 'talk') {
        if (dur > 4 || talkCount >= 2) {
          const say = String(sAny.say ?? sAny.title ?? scriptText);
          const beats = extractBeats(say, wantedFor(dur));
          sAny.kind = 'points';
          sAny.items = beats.length >= 2
            ? beats.map((b) => ({ title: b.slice(0, 16), desc: b.slice(16, 34) || undefined }))
            : [{ title: say.slice(0, 20) }, { title: '继续往下看' }];
          delete sAny.say;
        } else {
          talkCount += 1;
        }
      }
      // bars：数据不足 2 条时转 points，用口播要点代替（绝不编造数据）。
      if (s.kind === 'bars') {
        const data = (Array.isArray(sAny.data) ? sAny.data : []) as Array<{ label: string; value: number }>;
        if (data.length < 2) {
          sAny.kind = 'points';
          const beats = extractBeats(scriptText, wantedFor(dur));
          const fallbackItems: Array<{ title: string; desc?: string }> = beats.map((b, k) => k === 0 && data[0]
            ? { title: data[0].label, desc: `数值 ${data[0].value}` }
            : { title: b.slice(0, 16), desc: b.slice(16, 34) || undefined });
          if (!fallbackItems.length) fallbackItems.push({ title: sAny.title ? String(sAny.title) : '要点' });
          sAny.items = fallbackItems;
          delete sAny.data;
        }
      }
      // points：补足到 wanted 个不同要点。已有的保留在前，缺的从口播节奏点补，绝不重复。
      // 用 sAny.kind —— title/talk/bars 降级成 points 后也要继续补足，否则会是空画面。
      if (sAny.kind === 'points') {
        const wanted = wantedFor(dur);
        const items = (Array.isArray(sAny.items) ? sAny.items : []) as Array<{ title?: string; desc?: string }>;
        const seen = new Set(items.map((it) => String(it.title ?? '').replace(/\s/g, '').slice(0, 6)));
        if (items.length < wanted) {
          for (const b of extractBeats(scriptText, wanted + 2)) {
            if (items.length >= wanted) break;
            const key = b.replace(/\s/g, '').slice(0, 6);
            if (seen.has(key)) continue;
            seen.add(key);
            items.push({ title: b.slice(0, 16), desc: b.slice(16, 34) || undefined });
          }
        }
        sAny.items = items;
      }
    }

    /**
     * 【画面贴合口播的核心】把每条要点的 anchor 关键词定位到字级时间戳的真实发声时刻。
     * 借鉴 article-to-video 的 at(line, kw)：念到哪个词，画面那一条就在哪一秒出现。
     * 找不到锚点或没配 words 时留空，模板回退到均分 beatStep，绝不比"画面乱配"更差。
     */
    const cleanWords = dedupeWords(input.words ?? []);
    let anchorTotal = 0;
    let anchorHit = 0;
    if (cleanWords.length) {
      normalizedShots.forEach((s, i) => {
        const sAny = s as unknown as Record<string, unknown>;
        const shot = input.shots[i];
        if (!shot) return;
        const shotStart = shot.startMs;
        const shotEnd = shot.endMs;
        const shotSec = Math.max(0.5, (shotEnd - shotStart) / 1000);
        const listKeys = ['items', 'data'] as const;
        for (const key of listKeys) {
          const list = Array.isArray(sAny[key]) ? (sAny[key] as Array<Record<string, unknown>>) : [];
          for (const entry of list) {
            const anchor = String(entry.anchor ?? '').trim();
            if (!anchor) continue;
            anchorTotal += 1;
            // 硬校验：anchor 必须真在该镜口播里出现，杜绝模型编词造成画面乱配。
            if (!normalize(shot.scriptText).includes(normalize(anchor))) continue;
            const absMs = locatePhraseMs(anchor, cleanWords, shotStart, shotEnd);
            if (absMs == null) continue;
            // 换算成镜头内相对秒数，钳制在 [0.25, 镜头末-0.4]，保证骨架先立起、元素不会晚到画面空。
            const at = Math.min(shotSec - 0.4, Math.max(0.25, (absMs - shotStart) / 1000));
            entry.at = Number(at.toFixed(2));
            anchorHit += 1;
          }
        }
        // 同一镜头内按出场时间排序，避免后面的词条先出、时间倒退。
        for (const key of listKeys) {
          const list = Array.isArray(sAny[key]) ? (sAny[key] as Array<Record<string, unknown>>) : [];
          const withAt = list.filter((e) => typeof e.at === 'number');
          const noAt = list.filter((e) => typeof e.at !== 'number');
          if (withAt.length >= 2) {
            withAt.sort((a, b) => (a.at as number) - (b.at as number));
            // 最小间隔保护：两个锚点挨得太近(<0.5s)时会同时冒出，画面像卡住。
            // 只做小幅顺延，不破坏"念到词才出"的大体对应。
            const MIN_GAP = 0.5;
            for (let k = 1; k < withAt.length; k++) {
              const prev = withAt[k - 1].at as number;
              const cur = withAt[k].at as number;
              if (cur - prev < MIN_GAP) {
                withAt[k].at = Number(Math.min(shotSec - 0.3, prev + MIN_GAP).toFixed(2));
              }
            }
            sAny[key] = [...withAt, ...noAt];
          }
        }
      });
      this.logger.log(
        `锚点命中 ${anchorHit}/${anchorTotal}（画面词条定位到真实发声时刻，未命中回退均分）`,
      );
    }

    /**
     * 事件密度改造：模板内部元素在开头 1-1.5s 出完后就静止，长镜头必然出现画面空档。
     * 把 >3.2s 的镜头拆成多个 2.4-3.0s 子镜，要点分批展开（每次多露一条），
     * 让整条时间轴始终有动画事件，符合「平均≤1.6s、空档≤2.3s」铁律。
     */
    // 一个分镜 = 一个 skill 镜头，绝不拆镜重复播放。
    // 动画密度由模板的自适应节奏（beatStep）保证：镜头内不同要点依次铺满时长。
    const MAX_SHOT_SEC = Number.MAX_SAFE_INTEGER;
    const story: Array<Record<string, unknown>> = [];
    for (const s of normalizedShots) {
      const shotDur = Number(s.dur) || 3;
      if (shotDur <= MAX_SHOT_SEC + 0.4) {
        story.push({ ...s, dur: shotDur });
        continue;
      }
      const count = Math.ceil(shotDur / MAX_SHOT_SEC);
      const partDur = shotDur / count;
      const sAny = s as Record<string, unknown>;
      const items = Array.isArray(sAny.items) ? (sAny.items as unknown[]) : [];
      const data = Array.isArray(sAny.data) ? (sAny.data as unknown[]) : [];
      for (let p = 0; p < count; p += 1) {
        const piece: Record<string, unknown> = { ...sAny, dur: Number(partDur.toFixed(2)), index: story.length + 1 };
        // 要点分批：第 p 个子镜显示前 (p+1) 条，画面持续有新内容进来。
        if (items.length > 1) {
          piece.items = items.slice(0, Math.min(items.length, p + 2));
        }
        if (data.length > 1) {
          piece.data = data.slice(0, Math.min(data.length, p + 2));
        }
        // 子镜之间统一淡入；首镜不做转场。
        piece.trans = story.length === 0 ? undefined : { in: 'fade', dur: 0.35 };
        story.push(piece);
      }
    }
    // 渲染时长 = 口播/音频时长（补偿前的 Σdur）。渲染器按这个秒数截帧。
    const totalDurationSec = story.reduce((sum, s) => sum + Number(s.dur), 0);
    /**
     * 片尾安全垫：TTS 字级时间戳的最后一字结束时间可能比 WAV 文件尾早几十到几百毫秒；
     * mux 用 -shortest 取较短者，若画面恰好停在最后一字，音频尾部会被截掉。
     * 给最后一镜加 0.45s 尾巴，确保画面 >= 音频，输出时长由音频决定。
     */
    const TAIL_PAD_SEC = 0.45;

    /**
     * 转场补偿（关键）：explainer 模板的转场是「重叠」的——镜头 i 的淡入会吃掉上一镜
     * 末尾 trDur 秒，模板真实时间轴 = Σstory.dur - Σ转场。若不补偿，画面会比口播早结束
     * （29 镜 × 0.45s ≈ 12.6s），表现为「画面播完了声音还没完」。
     * 修法：把每镜被「下一镜转场」吃掉的时间加回自己 dur 的尾部：
     *   dur_i' = dur_i + trans_{i+1}
     * 于是模板真实时间轴 = (Σdur + Σ转场) - Σ转场 = Σdur = totalDurationSec，
     * 正好等于渲染器截帧时长和音频时长；同时镜头切换点仍精确落在口播时间轴上。
     */
    for (let i = 0; i < story.length - 1; i++) {
      const next = story[i + 1] as Record<string, unknown>;
      const nextTrans = next.trans as { in?: string; dur?: number } | undefined;
      const overlap = nextTrans && nextTrans.in && nextTrans.in !== 'cut'
        ? Math.max(0, Number(nextTrans.dur) || 0.45)
        : 0;
      if (overlap > 0) {
        story[i] = { ...story[i], dur: Number((Number(story[i].dur) + overlap).toFixed(3)) };
      }
    }
    const last = story[story.length - 1] as Record<string, unknown>;
    story[story.length - 1] = { ...last, dur: Number((Number(last.dur) + TAIL_PAD_SEC).toFixed(3)) };
    const renderDurationSec = Number((totalDurationSec + TAIL_PAD_SEC).toFixed(3));

    const result = await this.runner.run({
      skillCode: 'narrative.explainer',
      inputs: { story, theme: 'midnight', kicker: '要点速览', dur: renderDurationSec },
      render: {
        durationSec: renderDurationSec,
        fps: input.fps,
        width: input.width,
        height: input.height,
      },
      workspaceId: input.workspaceId,
    });

    if (!result.ok || !result.outputPath) {
      return {
        ok: false,
        plan: planned,
        error: result.error ?? '叙事渲染失败',
        durationMs: Date.now() - started,
      };
    }

    this.logger.log(
      `叙事渲染完成：${story.length} 镜 / ${renderDurationSec.toFixed(1)}s（含片尾安全垫） / ${Date.now() - started}ms`,
    );
    return {
      ok: true,
      outputPath: result.outputPath,
      plan: planned,
      durationMs: Date.now() - started,
    };
  }
}

/** 与 explainer.html 的 ICON 白名单保持一致；缺失/非法图标按语义兜底。 */
const ICON_FALLBACKS = ['bulb', 'chart', 'trend', 'star', 'bolt', 'globe', 'users', 'layers'];
const ICON_RULES: Array<[RegExp, string]> = [
  [/车|法拉利|跑车|汽车|驾驶/, 'car'],
  [/钱|美元|预算|花光|价格|花|买|费用|财富/, 'money'],
  [/飞机|旅行|飞/, 'rocket'],
  [/游戏|玩具|网页|点击|玩|网站/, 'play'],
  [/时间|年|秒|慢|快/, 'clock'],
  [/人|用户|网友|全球|大家/, 'users'],
  [/增长|更多|增加|上升/, 'trend'],
  [/数据|统计|数字|比例/, 'chart'],
  [/难|累|坑|问题|失败/, 'bolt'],
  [/奖|冠军|赢|第一/, 'trophy'],
];

function inferIcon(raw: unknown, text: string, index: number): string {
  const name = String(raw ?? '').trim();
  if (name) return name;
  for (const [re, icon] of ICON_RULES) {
    if (re.test(text)) return icon;
  }
  return ICON_FALLBACKS[index % ICON_FALLBACKS.length];
}
