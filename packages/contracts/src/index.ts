import { z } from 'zod';

export const shotSourceSchema = z.enum(['SKILL', 'BROLL', 'VIDEO_MODEL']);

export const storyboardShotSchema = z.object({
  index: z.number().int().positive(),
  scriptText: z.string().min(1),
  startMs: z.number().int().nonnegative(),
  endMs: z.number().int().positive(),
  sourceReference: z.string().nullable(),
  audiencePoint: z.string().min(1),
  subject: z.string().min(1),
  action: z.string().min(1),
  cameraMove: z.string().optional(),
  onScreenText: z.string().optional(),
  targetDurationMs: z.number().int().positive(),
  recommendedSource: shotSourceSchema,
  recommendationReason: z.string().min(1),
});

export const storyboardDraftSchema = z.object({
  language: z.string().min(2),
  aspectRatio: z.enum(['9:16', '16:9']),
  shots: z.array(storyboardShotSchema).min(1).max(60),
});

export type StoryboardShot = z.infer<typeof storyboardShotSchema>;
export type StoryboardDraft = z.infer<typeof storyboardDraftSchema>;

export const scriptDraftSchema = z.object({
  angle: z.string().min(1),
  audienceQuestion: z.string().min(1),
  promise: z.string().min(1),
  paragraphs: z.array(
    z.object({
      kind: z.enum(['opening', 'body', 'turn', 'ending']),
      text: z.string().min(1),
      sourceReference: z.string().nullable(),
      markedAsModelAdded: z.boolean().default(false),
    }),
  ),
  estimatedDurationSec: z.number().int().positive(),
});

export type ScriptDraft = z.infer<typeof scriptDraftSchema>;

export const articleAnalysisSchema = z.object({
  title: z.string().min(1),
  topics: z.array(z.string()).min(1),
  claims: z.array(
    z.object({
      text: z.string().min(1),
      sourceReference: z.string().nullable(),
    }),
  ),
  summary: z.string().min(1),
});

export type ArticleAnalysis = z.infer<typeof articleAnalysisSchema>;

/**
 * 结构化画面契约：一句口播到底画什么。
 * anchor 必须是这句口播里连续原样出现的词，渲染时画面元素就在这个词上出场。
 */
export const visualSpecSchema = z.object({
  subject: z.string().default(''),
  action: z.string().default(''),
  data: z.string().default(''),
  relation: z.string().default(''),
  emphasis: z.string().default(''),
  anchor: z.string().default(''),
  icon: z.string().default(''),
  reason: z.string().default(''),
});
export type VisualSpec = z.infer<typeof visualSpecSchema>;

/** Agent 读完文章后给出的 skill 使用计划：选哪个 skill、填什么参数。 */
export const skillPlanSchema = z.object({
  skillCode: z.string().min(1),
  reason: z.string().min(1),
  inputs: z.record(z.unknown()),
  confidence: z.number().min(0).max(1).default(0.8),
  visualSpec: visualSpecSchema.optional(),
});
export type SkillPlan = z.infer<typeof skillPlanSchema>;

/**
 * 叙事镜头：explainer 模板的镜头表契约。
 * 每镜一个 kind，镜头内部由模板按时间逐帧推进（骨架先行 + 元素踩点出场），
 * 不是静态字卡。dur 单位秒，由分镜时间轴换算。
 */
export const narrativeShotSchema = z.object({
  index: z.number().int().positive(),
  kind: z.enum(['title', 'talk', 'points', 'bars', 'counter', 'outro']),
  dur: z.number().positive(),
  title: z.string().optional(),
  sub: z.string().optional(),
  say: z.string().optional(),
  // 模型有时把要点写成纯字符串（["结论一","结论二"]），这里兼容，由 NarrativeService 归一化。
  items: z.array(z.union([
    z.object({
      icon: z.string().optional(),
      title: z.string(),
      desc: z.string().optional(),
      // anchor：这条要点对应的口播关键词（必须是该镜 scriptText 的子串）。
      // at：服务端用字级时间戳算出的镜头内出场秒数，模板优先按它触发；没有则回退均分。
      anchor: z.string().optional(),
      at: z.number().optional(),
    }),
    z.string(),
  ])).optional(),
  data: z.array(z.object({
    label: z.string(),
    value: z.number(),
    color: z.enum(['bad', 'accent', 'accent2', 'good']).optional(),
    anchor: z.string().optional(),
    at: z.number().optional(),
  })).optional(),
  unit: z.string().optional(),
  foot: z.string().optional(),
  marks: z.array(z.string()).optional(),
  // counter 镜头：说说车就画车，每点一次多一台；也可用于金额/数量递增。
  symbol: z.string().optional(),
  countFrom: z.number().optional(),
  countTo: z.number().optional(),
  step: z.number().optional(),
  caption: z.string().optional(),
  trans: z.object({ in: z.string(), dur: z.number().optional() }).optional(),
});
export type NarrativeShot = z.infer<typeof narrativeShotSchema>;

export const narrativePlanSchema = z.object({
  shots: z.array(narrativeShotSchema).min(1),
});
export type NarrativePlan = z.infer<typeof narrativePlanSchema>;

export function validateStoryboardTimeline(draft: StoryboardDraft): void {
  const sorted = [...draft.shots].sort((a, b) => a.startMs - b.startMs);
  sorted.forEach((shot, i) => {
    if (shot.endMs <= shot.startMs) {
      throw new Error(`Shot ${shot.index}: endMs must be greater than startMs`);
    }
    if (i > 0 && shot.startMs < sorted[i - 1].endMs) {
      throw new Error(`Shot ${shot.index}: timeline overlaps previous shot`);
    }
    if (i > 0 && shot.startMs > sorted[i - 1].endMs + 1000) {
      throw new Error(`Shot ${shot.index}: timeline has a gap larger than 1s`);
    }
  });
}
