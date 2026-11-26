import { Logger } from '@nestjs/common';

/**
 * 字级时间戳对齐 —— 音画同步的核心规则。
 *
 * 背景：TTS（DashScope）会返回每个字的 beginTime/endTime，这是口播的“真实时间轴”。
 * 但分镜模型只看到文本，它输出的 startMs/endMs 是按字数猜的，与真实语速无关，
 * 于是出现“说到 A 句、画面却是 B 句”的错位。
 *
 * 规则：分镜的 startMs/endMs 一律不采信模型输出，而是拿分镜文案到字级时间轴里定位，
 * 用该文案第一个字和最后一个字的真实时间作为这一镜的起止。找不到精确匹配时按顺序
 * 就近定位，绝不回退到“按字数比例估算”——那正是错位的根源。
 */

export interface WordStamp {
  text: string;
  beginTime: number;
  endTime: number;
}

export interface TimedShot {
  scriptText: string;
  startMs: number;
  endMs: number;
}

/**
 * 归一化：只保留 Unicode 字母/数字/汉字，其余一律丢掉。
 * 不能用"常见标点白名单"——TTS 会把中点识别成 `•`、把空格吞掉，
 * 漏掉任意一个符号都会让整句匹配失败，退化成按时间平分（那正是错位的根源）。
 */
export function normalize(s: string): string {
  return String(s ?? '')
    .replace(/[^\p{L}\p{N}]/gu, '')
    .toLowerCase();
}

/**
 * 把一个关键词/短语定位到字级时间轴上的真实发声时间。
 * 用于「画面贴合口播」：要点绑定的 anchor 说到哪一刻，画面就在哪一刻切换。
 *
 * @param phrase 关键词（可以是带标点的原文片段，内部会归一化）
 * @param words 去重后的字级时间戳
 * @param fromMs 起始查找时间（本镜开头），避免跨镜误匹配到前面的相同词
 * @param toMs 结束查找时间（本镜结尾）
 * @returns 命中的 beginTime（毫秒）；找不到返回 null，由调用方回退均分
 */
export function locatePhraseMs(
  phrase: string,
  words: WordStamp[],
  fromMs: number,
  toMs: number,
): number | null {
  const needle = normalize(phrase);
  if (!needle || !words?.length) return null;

  const chars: Array<{ ch: string; t: number }> = [];
  for (const w of words) {
    for (const ch of normalize(w.text)) chars.push({ ch, t: w.beginTime });
  }
  if (!chars.length) return null;

  // 先把查找窗口换算成字符下标，保证只在「本镜」范围内匹配。
  let lo = 0;
  let hi = chars.length;
  while (lo < hi && chars[lo].t < fromMs - 120) lo += 1;
  while (hi > lo && chars[hi - 1].t > toMs + 120) hi -= 1;

  const window = chars.slice(lo, hi).map((c) => c.ch).join('');
  let pos = window.indexOf(needle);
  // 逐级放宽：整词 → 前 4 字 → 前 2 字，兼容 TTS 把标点/数字读成别的形式。
  if (pos < 0 && needle.length > 4) pos = window.indexOf(needle.slice(0, 4));
  if (pos < 0 && needle.length > 2) pos = window.indexOf(needle.slice(0, 2));
  if (pos < 0) return null;
  return chars[lo + pos]?.t ?? null;
}

/** DashScope 的 result-generated 事件会重复推送同一批字，按 text+beginTime 去重。 */
export function dedupeWords(words: WordStamp[]): WordStamp[] {
  const seen = new Set<string>();
  const out: WordStamp[] = [];
  for (const w of words ?? []) {
    const key = `${w.text}|${w.beginTime}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(w);
  }
  // 按时间排序，去掉 beginTime 倒退的异常项
  out.sort((a, b) => a.beginTime - b.beginTime);
  return out;
}

/**
 * 把分镜文案对齐到字级时间轴。
 * @param shots 模型产出的分镜（只用 scriptText，时间会被覆盖）
 * @param words TTS 字级时间戳（去重后）
 * @param audioDurationMs 音频真实时长
 */
export function alignShotsToSpeech(
  shots: TimedShot[],
  words: WordStamp[],
  audioDurationMs: number,
  logger?: Logger,
): TimedShot[] {
  const clean = dedupeWords(words);
  if (!clean.length || !shots.length) {
    logger?.warn('字级时间轴为空，无法精确对齐（将保留分镜原时间）');
    return shots.map((s) => ({ ...s }));
  }

  // 拼接完整口播文本，并记录每个归一化字符对应的时间下标
  const chars: Array<{ ch: string; idx: number }> = [];
  clean.forEach((w, idx) => {
    for (const ch of normalize(w.text)) chars.push({ ch, idx });
  });
  const fullText = chars.map((c) => c.ch).join('');
  const totalMs = audioDurationMs || clean[clean.length - 1].endTime;

  /**
   * 两遍扫描：
   * 1) 先定位每镜在完整文字里的"起点"（整句 > 8字锚点 > 4字锚点 > 2字锚点 > 顺序游标）。
   * 2) 用"下一镜起点"作为本镜终点，而不是按本镜文案长度推算终点。
   * TTS 会把"30万"读成"三零万"、"9月"读成"九月"、句点读成"点"，
   * 按文案长度算终点会越走越偏；按下一镜起点切段则天然覆盖这些读法差异。
   */
  const starts: number[] = [];
  let searchFrom = 0;
  for (const shot of shots) {
    const needle = normalize(shot.scriptText);
    let pos = -1;
    if (needle.length) {
      pos = fullText.indexOf(needle, searchFrom);
      if (pos < 0 && needle.length > 8) pos = fullText.indexOf(needle.slice(0, 8), searchFrom);
      if (pos < 0 && needle.length > 4) pos = fullText.indexOf(needle.slice(0, 4), searchFrom);
      if (pos < 0 && needle.length > 1) pos = fullText.indexOf(needle.slice(0, 2), searchFrom);
    }
    if (pos < searchFrom) pos = searchFrom;
    starts.push(pos);
    searchFrom = pos;
  }

  const result: TimedShot[] = [];
  for (let i = 0; i < shots.length; i++) {
    const startChar = starts[i];
    const nextChar = i + 1 < starts.length ? starts[i + 1] : fullText.length;
    let startMs = startChar < fullText.length ? clean[chars[startChar].idx].beginTime : totalMs;
    let endMs = nextChar - 1 >= startChar && nextChar - 1 < fullText.length
      ? clean[chars[nextChar - 1].idx].endTime
      : startMs;
    if (result.length) {
      startMs = Math.max(startMs, result[result.length - 1].endMs);
      endMs = Math.max(endMs, startMs);
    }
    result.push({ ...shots[i], startMs: Math.round(startMs), endMs: Math.round(endMs) });
  }

  // 镜头之间不许留缝：把每个空档并进上一镜的尾部。
  // 否则 story 的 Σdur 会小于音频时长，mux -shortest 又会把音频尾巴截掉。
  for (let i = 0; i < result.length - 1; i++) {
    result[i] = { ...result[i], endMs: result[i + 1].startMs };
  }
  // 微镜头合并：同一文案重复锚点会切出 0ms 镜头，模板来不及画任何东西。
  // 从下一镜借一段时间，保证每镜至少 600ms，且下一镜仍为正时长。
  for (let i = 0; i < result.length - 1; i++) {
    const dur = result[i].endMs - result[i].startMs;
    if (dur >= 600) continue;
    const next = result[i + 1];
    const nextDur = next.endMs - next.startMs;
    if (nextDur <= 1200) continue;
    const lend = Math.min(1200, Math.floor(nextDur / 2));
    const boundary = result[i].startMs + lend;
    result[i] = { ...result[i], endMs: boundary };
    result[i + 1] = { ...next, startMs: boundary };
  }

  // 最后一镜必须铺到音频真实结束 —— 杜绝“画面完了声音还在”
  if (result.length) {
    result[result.length - 1] = { ...result[result.length - 1], endMs: totalMs };
  }

  logger?.log(
    `音画对齐完成：${result.length} 镜 / ${totalMs}ms，` +
    `首镜 ${result[0].startMs}-${result[0].endMs}ms，末镜 ${result[result.length - 1].startMs}-${result[result.length - 1].endMs}ms`,
  );
  return result;
}
