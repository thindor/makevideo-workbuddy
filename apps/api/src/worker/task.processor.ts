import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Job } from 'bullmq';
import {
  ProjectStage,
  ScriptMode,
  ShotSource,
  TaskStatus,
  TaskType,
} from '@prisma/client';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service';
import { CreditsService } from '../credits/credits.service';
import { TextProvider } from '../providers/text.provider';
import { TtsProvider } from '../providers/tts.provider';
import { StorageProvider } from '../providers/storage.provider';
import { ScriptDraft, StoryboardDraft } from '@app/contracts';
import { mediaDefaults } from '../config/defaults';
import { CreditRulesService } from '../credits/credit-rules.service';
import { renderVideo, RenderShot } from './ffmpeg';
import { CommerceService } from '../commerce/commerce.service';
import { NarrativeService } from '../skills/narrative.service';
import { SkillRunnerService } from '../skills/skill-runner.service';
import { alignShotsToSpeech, dedupeWords, locatePhraseMs, type WordStamp } from './speech-align';

/** 自动分镜的 B-roll 推荐降级为信息图时，在推荐理由里留痕，便于前端提示用户。 */
function recommendationReasonWithFallback(reason: string | undefined, recommended: string): string {
  const base = reason ?? '';
  if (recommended === 'BROLL') {
    return `${base}（自动分镜无素材上下文，已用信息图兜底；可在工作台改为自有素材 B-roll）`.trim();
  }
  return base;
}

@Injectable()
export class TaskProcessor {
  private readonly logger = new Logger(TaskProcessor.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly credits: CreditsService,
    private readonly rules: CreditRulesService,
    private readonly text: TextProvider,
    private readonly tts: TtsProvider,
    private readonly storage: StorageProvider,
    private readonly config: ConfigService,
    private readonly commerce: CommerceService,
    private readonly narrative: NarrativeService,
    private readonly runner: SkillRunnerService,
  ) {}

  /** 处理 Outbox 业务事件（订单履约、月度维护等，无 GenerationTask）。 */
  private async handleBusinessEvent(
    data: { orderId?: string; reference?: string; jobKind?: string },
    jobName: string,
  ): Promise<void> {
    if (data.orderId || jobName === 'ORDER_FULFILL' || jobName === 'ORDER_CONFIRMED' || jobName === 'ORDER_REFUNDED') {
      const orderId = data.orderId;
      if (orderId) {
        if (jobName === 'ORDER_REFUNDED') {
          const result = await this.commerce.reverseOrderCredits(orderId, data.reference ?? '管理员退款');
          this.logger.log(`Order ${orderId} refunded, reversed ${result.reversed} credits`);
        } else {
          await this.commerce.fulfillOrder(orderId, data.reference ?? jobName);
          this.logger.log(`Order ${orderId} fulfilled via ${jobName}`);
        }
      }
      return;
    }
    if (jobName === 'MAINTENANCE') {
      const result = await this.commerce.runMaintenance();
      this.logger.log(`Maintenance: ${JSON.stringify(result)}`);
      return;
    }
    this.logger.warn(`Unknown business event ${jobName}`);
  }

  async handle(job: Job): Promise<void> {
    const data = job.data as { taskId?: string; orderId?: string; reference?: string; jobKind?: string };
    // Outbox 投递的业务事件（无 GenerationTask），例如订单履约、月度维护
    if (!data.taskId && (data.orderId || data.jobKind)) {
      await this.handleBusinessEvent(data, job.name);
      return;
    }
    const taskId = String(data.taskId ?? '');
    if (!taskId) {
      this.logger.warn(`Job ${job.id} has no taskId`);
      return;
    }
    const task = await this.prisma.generationTask.findUnique({ where: { id: taskId } });
    if (!task) {
      this.logger.warn(`Task ${taskId} not found`);
      return;
    }
    if (task.status === TaskStatus.SUCCEEDED || task.status === TaskStatus.PARTIAL_SUCCESS) {
      return;
    }
    await this.prisma.generationTask.update({
      where: { id: taskId },
      data: { status: TaskStatus.RUNNING, providerTaskId: job.id },
    });

    try {
      switch (task.type) {
        case TaskType.ARTICLE_ANALYZE:
          await this.handleArticleAnalyze(task);
          break;
        case TaskType.SCRIPT_GENERATE:
          await this.handleScriptGenerate(task);
          break;
        case TaskType.TTS_FULL:
          await this.handleTtsFull(task, task.workspaceId);
          break;
        case TaskType.STORYBOARD_PLAN:
          await this.handleStoryboard(task);
          break;
        case TaskType.RENDER:
          await this.handleRender(task);
          break;
        default:
          throw new Error(`Unsupported task type in worker: ${task.type}`);
      }
      await this.prisma.generationTask.update({
        where: { id: taskId },
        data: { status: TaskStatus.SUCCEEDED, errorMessage: null, errorCode: null },
      });
      await this.credits.settle({ taskId, actualAmount: task.creditsReserved, reason: `${task.type} 结算` });
    } catch (error) {
      const message = (error as Error).message;
      this.logger.error(`Task ${taskId} (${task.type}) failed: ${message}`);
      await this.prisma.generationTask.update({
        where: { id: taskId },
        data: {
          status: TaskStatus.FAILED,
          errorCode: 'PROCESSING_FAILED',
          errorMessage: message.slice(0, 1000),
        },
      });
      await this.credits.release(taskId, '任务处理失败退款');
      if (task.projectId) {
        await this.prisma.project.update({
          where: { id: task.projectId },
          data: { stage: ProjectStage.PARTIAL_FAILED },
        });
      }
      throw error;
    }
  }

  private async handleArticleAnalyze(task: { id: string; projectId: string | null; workspaceId: string; inputSnapshot: unknown }) {
    const input = task.inputSnapshot as { articleSourceId?: string };
    const source = await this.prisma.articleSource.findUnique({
      where: { id: input.articleSourceId ?? '' },
    });
    if (!source) throw new Error('ArticleSource missing');
    const analysis = await this.text.analyzeArticle({ title: source.title, content: source.contentText }, { projectId: task.projectId ?? undefined });
    // 富文本/链接导入会把媒体清单、来源地址、warnings 等写进 metadata。
    // analyzeArticle 调用大模型期间，用户可能重新粘贴/导入媒体并写入新字段；
    // 若用任务开始时读到的 source.metadata 合并，会把这几秒内写入的媒体信息覆盖掉（读-改-写竞态）。
    // 所以写回前重新读一次最新 metadata，在其基础上只叠加分析结果自身的键。
    const latest = await this.prisma.articleSource.findUnique({
      where: { id: source.id },
      select: { metadata: true },
    });
    const previous = (latest?.metadata ?? source.metadata ?? {}) as Record<string, unknown>;
    const merged: Record<string, unknown> = {
      ...previous,
      ...(analysis as unknown as Record<string, unknown>),
    };
    await this.prisma.articleSource.update({
      where: { id: source.id },
      data: { metadata: merged as never },
    });
    if (task.projectId) {
      await this.prisma.project.update({
        where: { id: task.projectId },
        data: { stage: ProjectStage.CONTENT_PENDING },
      });
      // 分析完成后自动串联「生成口播稿」，避免项目卡在 CONTENT_PENDING 空转。
      // 之前的链路只跑到文章分析就停了：stage 变成「待生成口播稿」，却没有任何
      // 环节创建 SCRIPT_GENERATE 任务，前端又只在口播稿存在时渲染，用户看到空白。
      // 串联失败（如积分不足）不影响已成功的分析结果，前端会显示失败原因与重试入口。
      try {
        await this.chainScriptGeneration(task.projectId, task.workspaceId, task.id);
      } catch (chainError) {
        this.logger.error(`项目 ${task.projectId} 自动串联口播稿失败：${(chainError as Error).message}`);
      }
    }
  }

  /**
   * 文章分析成功后自动串联口播稿生成任务。
   * 幂等：已有SCRIPT_GENERATE任务（任意状态）或已有口播稿时不重复创建，
   * 这样分析任务重试、worker 重复消费都不会重复扣费。
   */
  private async chainScriptGeneration(projectId: string, workspaceId: string, analysisTaskId: string) {
    const existingTask = await this.prisma.generationTask.findFirst({
      where: { projectId, type: TaskType.SCRIPT_GENERATE },
      select: { id: true },
    });
    if (existingTask) {
      this.logger.log(`项目 ${projectId} 已有口播稿任务，跳过自动串联`);
      return;
    }
    const existingScript = await this.prisma.scriptDraft.findFirst({
      where: { projectId },
      select: { id: true },
    });
    if (existingScript) {
      this.logger.log(`项目 ${projectId} 已有口播稿，跳过自动串联`);
      return;
    }

    const project = await this.prisma.project.findUnique({
      where: { id: projectId },
      select: { scriptMode: true },
    });
    // 原文逐字朗读模式同步生成，无需再排一个异步任务
    if (project?.scriptMode === ScriptMode.ORIGINAL) {
      await this.createOriginalScript(projectId);
      return;
    }

    const cost = await this.rules.operation("SCRIPT_GENERATE");
    const newTask = await this.prisma.generationTask.create({
      data: {
        workspaceId,
        projectId,
        type: TaskType.SCRIPT_GENERATE,
        status: TaskStatus.QUEUED,
        idempotencyKey: randomUUID(),
        inputSnapshot: { analysisTaskId } as never,
      },
    });
    await this.credits.reserve({
      workspaceId,
      taskId: newTask.id,
      amount: cost,
      reason: `${TaskType.SCRIPT_GENERATE} 自动串联预占`,
    });
    await this.prisma.outboxEvent.create({
      data: {
        aggregateType: 'GenerationTask',
        aggregateId: newTask.id,
        eventType: TaskType.SCRIPT_GENERATE,
        payload: { taskId: newTask.id, input: { analysisTaskId } } as never,
      },
    });
    this.logger.log(`项目 ${projectId} 已自动串联口播稿任务 ${newTask.id}`);
  }

  /** 原文模式：不调用模型，直接把原文切成段落作为口播稿。 */
  private async createOriginalScript(projectId: string) {
    const project = await this.prisma.project.findUnique({
      where: { id: projectId },
      include: { articleSource: true },
    });
    if (!project?.articleSource) throw new Error('ArticleSource missing');
    const content = project.articleSource.contentText;
    const lines = content.split(/\n+/).map((p) => p.trim()).filter(Boolean);
    const paragraphs = lines.map((text, i) => ({
      kind: i === 0 ? 'opening' : i === lines.length - 1 ? 'ending' : 'body',
      text,
      sourceReference: text.slice(0, 40),
      markedAsModelAdded: false,
    }));
    const agg = await this.prisma.scriptDraft.aggregate({
      where: { projectId },
      _max: { version: true },
    });
    const script = await this.prisma.scriptDraft.create({
      data: {
        projectId,
        mode: ScriptMode.ORIGINAL,
        version: (agg._max.version ?? 0) + 1,
        content: { paragraphs, angle: '原文模式', promise: '逐字还原原文', audienceQuestion: '' } as never,
        estimatedDurationSec: Math.max(1, Math.ceil(content.replace(/\s/g, '').length / 4.5)),
      },
    });
    await this.prisma.project.update({
      where: { id: projectId },
      data: { stage: ProjectStage.AUDIO_PENDING, currentScriptId: script.id },
    });
    this.logger.log(`项目 ${projectId} 原文模式口播稿已生成`);
  }

  private async handleScriptGenerate(task: { id: string; projectId: string | null; inputSnapshot: unknown }) {
    const input = task.inputSnapshot as { analysisTaskId?: string };
    const analysisTask = await this.prisma.generationTask.findUnique({
      where: { id: input.analysisTaskId ?? '' },
    });
    if (!analysisTask || !task.projectId) throw new Error('Analysis task or project missing');
    const project = await this.prisma.project.findUnique({
      where: { id: task.projectId },
      include: { articleSource: true },
    });
    if (!project?.articleSource) throw new Error('ArticleSource missing');
    const analysis = await this.prisma.articleSource.findUnique({
      where: { id: project.articleSource.id },
    });
    const meta = (analysis?.metadata ?? {}) as { summary?: string };
    const draft: ScriptDraft = await this.text.generateScript({
      title: project.articleSource.title,
      content: project.articleSource.contentText,
      angle: meta.summary,
    }, { projectId: task.projectId ?? undefined });
    const agg = await this.prisma.scriptDraft.aggregate({
      where: { projectId: project.id },
      _max: { version: true },
    });
    const script = await this.prisma.scriptDraft.create({
      data: {
        projectId: project.id,
        mode: ScriptMode.AI_ADAPTED,
        version: (agg._max.version ?? 0) + 1,
        content: draft as never,
        estimatedDurationSec: draft.estimatedDurationSec,
      },
    });
    await this.prisma.project.update({
      where: { id: project.id },
      data: { stage: ProjectStage.AUDIO_PENDING, currentScriptId: script.id },
    });
  }

  private async handleTtsFull(task: { id: string; projectId: string | null; inputSnapshot: unknown }, workspaceId: string) {
    const input = task.inputSnapshot as { scriptId?: string; voice?: string | null };
    const script = await this.prisma.scriptDraft.findUnique({ where: { id: input.scriptId ?? '' } });
    if (!script || !task.projectId) throw new Error('Script missing');
    const scriptObj = script.content as ScriptDraft;
    const text = (scriptObj.paragraphs ?? []).map((p) => p.text).join('\n');
    if (!text.trim()) throw new Error('Script text is empty');

    /**
     * 🔴 长文必须分段合成。DashScope 单次 TTS 在约 120 秒处截断，
     * 且把后续字的时间戳全部压到 1ms/字；只靠单请求结果会让后半段口播根本不存在。
     * 这里按句子切成 ≤260 字的小段，逐段合成后用 ffmpeg 拼接，
     * 并把每段字级时间戳加上累计偏移，得到完整、真实的时间轴。
     */
    const chunks = splitForTts(text, 260);
    const workDir = join(tmpdir(), `mv-tts-${randomUUID()}`);
    await mkdir(workDir, { recursive: true });
    const chunkFiles: string[] = [];
    const allWords: WordStamp[] = [];
    let durationMs = 0;
    let audioBuffer: Buffer;
    try {
      for (let i = 0; i < chunks.length; i++) {
        const result = await this.tts.synthesize({
          text: chunks[i],
          voice: input.voice ?? undefined,
          responseFormat: 'wav',
          projectId: task.projectId ?? undefined,
        });
        const chunkMs = result.estimatedDurationMs > 0 ? result.estimatedDurationMs : 60_000;
        const chunkPath = join(workDir, `chunk-${i}.wav`);
        await writeFile(chunkPath, result.audio);
        chunkFiles.push(chunkPath);
        for (const w of result.wordTimestamps ?? []) {
          allWords.push({
            text: w.text,
            beginTime: w.beginTime + durationMs,
            endTime: w.endTime + durationMs,
          });
        }
        durationMs += chunkMs;
        this.logger.log(`TTS 分段 ${i + 1}/${chunks.length}：${chunkMs}ms，${(result.wordTimestamps ?? []).length} 字`);
      }
      const mergedPath = join(workDir, 'merged.wav');
      await this.concatWavFiles(chunkFiles, mergedPath);
      // 容器真实时长才是权威：分段 WAV 拼接会多出文件头/尾，估算之和会偏短。
      const probedMs = await this.probeAudioDurationMs(mergedPath);
      if (probedMs > 0) durationMs = probedMs;
      audioBuffer = await readFile(mergedPath);
    } finally {
      const { rm } = await import('node:fs/promises');
      await rm(workDir, { recursive: true, force: true }).catch(() => undefined);
    }

    const objectKey = `audio/${task.projectId}/${randomUUID()}.wav`;
    await this.storage.putObject(objectKey, audioBuffer, 'audio/wav');

    // 保存字级时间戳 + 段级时间轴。字级时间戳是音画精确对齐的唯一依据，绝不丢掉。
    const words = dedupeWords(allWords);
    const segments = buildTimeline(scriptObj, durationMs);
    const timeline = { words, segments } as never;
    this.logger.log(`TTS 完成：${chunks.length} 段 / ${durationMs}ms，字级时间戳 ${words.length} 字`);
    const agg = await this.prisma.audioTrack.aggregate({
      where: { projectId: task.projectId },
      _max: { version: true },
    });
    const audio = await this.prisma.audioTrack.create({
      data: {
        projectId: task.projectId,
        version: (agg._max.version ?? 0) + 1,
        objectKey,
        durationMs,
        timeline: timeline as never,
        status: 'READY',
      },
    });
    await this.prisma.project.update({
      where: { id: task.projectId },
      data: { stage: ProjectStage.STORYBOARD_PENDING, currentAudioId: audio.id },
    });

    // 配音完成后自动串联「生成分镜」，避免项目卡在 STORYBOARD_PENDING 空转。
    // 之前链路只跑到配音：stage 变成「待生成分镜」，却没有环节创建 STORYBOARD_PLAN 任务，
    // 前端顶部却显示「正在准备分镜 · 任务已提交」，用户会一直干等（实测卡住数小时）。
    // 串联失败（如积分不足）不影响已成功的配音，前端会显示失败原因与重试入口。
    try {
      await this.chainStoryboardGeneration(task.projectId, workspaceId, audio.id);
    } catch (chainError) {
      this.logger.error(`项目 ${task.projectId} 自动串联分镜失败：${(chainError as Error).message}`);
    }
  }

  /**
   * 配音成功后自动串联分镜任务。幂等：已有 STORYBOARD_PLAN 任务（任意状态）或已有镜头时不重复创建，
   * 这样配音任务重试、worker 重复消费都不会重复扣费。
   */
  private async chainStoryboardGeneration(projectId: string, workspaceId: string, audioId: string) {
    const existingTask = await this.prisma.generationTask.findFirst({
      where: { projectId, type: TaskType.STORYBOARD_PLAN },
      select: { id: true },
    });
    if (existingTask) {
      this.logger.log(`项目 ${projectId} 已有分镜任务，跳过自动串联`);
      return;
    }
    const existingShot = await this.prisma.shot.findFirst({
      where: { projectId },
      select: { id: true },
    });
    if (existingShot) {
      this.logger.log(`项目 ${projectId} 已有分镜，跳过自动串联`);
      return;
    }
    const project = await this.prisma.project.findUnique({
      where: { id: projectId },
      select: { aspectRatio: true },
    });
    const cost = await this.rules.operation("STORYBOARD_PLAN");
    const newTask = await this.prisma.generationTask.create({
      data: {
        workspaceId,
        projectId,
        type: TaskType.STORYBOARD_PLAN,
        status: TaskStatus.QUEUED,
        idempotencyKey: randomUUID(),
        inputSnapshot: { audioId, aspectRatio: project?.aspectRatio ?? 'RATIO_9_16' } as never,
      },
    });
    await this.credits.reserve({
      workspaceId,
      taskId: newTask.id,
      amount: cost,
      reason: `${TaskType.STORYBOARD_PLAN} 自动串联预占`,
    });
    await this.prisma.outboxEvent.create({
      data: {
        aggregateType: 'GenerationTask',
        aggregateId: newTask.id,
        eventType: TaskType.STORYBOARD_PLAN,
        payload: { taskId: newTask.id, input: { audioId, aspectRatio: project?.aspectRatio ?? 'RATIO_9_16' } } as never,
      },
    });
    this.logger.log(`项目 ${projectId} 已自动串联分镜任务 ${newTask.id}`);
  }

  private async handleStoryboard(task: { id: string; projectId: string | null; inputSnapshot: unknown }) {
    const input = task.inputSnapshot as { audioId?: string; aspectRatio?: string };
    const audio = await this.prisma.audioTrack.findUnique({ where: { id: input.audioId ?? '' } });
    if (!audio || !task.projectId) throw new Error('Audio missing');
    // 兼容新旧 timeline：新结构是 { words, segments }，旧结构是段数组。
    const tl = audio.timeline as unknown;
    const isNew = tl && typeof tl === 'object' && !Array.isArray(tl) && 'words' in (tl as object);
    const words: WordStamp[] = isNew ? ((tl as { words: WordStamp[] }).words ?? []) : [];
    const segments: Array<{ text: string; startMs: number; endMs: number }> = isNew
      ? ((tl as { segments: Array<{ text: string; startMs: number; endMs: number }> }).segments ?? [])
      : (tl as Array<{ text: string; startMs: number; endMs: number }>);
    const scriptText = segments.map((t) => t.text).join('\n');
    const rawRatio = String(input.aspectRatio ?? '9:16');
    const aspectRatio: '9:16' | '16:9' = rawRatio === 'RATIO_16_9' || rawRatio === '16:9' ? '16:9' : '9:16';

    const draft: StoryboardDraft = await this.text.generateStoryboard({
      scriptText,
      aspectRatio,
      sourceSummary: '',
    }, { projectId: task.projectId ?? undefined });
    // 模型偶发返回画幅原始枚举值，统一归一到契约显示值
    draft.aspectRatio = aspectRatio;

    // 🔴 音画同步核心：不采信模型编造的 startMs/endMs，用字级时间戳把每镜文案对齐到真实语音。
    // 这是“说到 A 句画面却是 B 句”的根治手段。
    const aligned = alignShotsToSpeech(draft.shots, words, audio.durationMs, this.logger);
    draft.shots = draft.shots.map((s, i) => ({ ...s, ...aligned[i] }));

    // 删除旧分镜，写入新分镜（版本重建）。
    // 旧候选和旧任务都外键引用 Shot，必须先解绑/删除，否则重建会撞外键约束。
    await this.prisma.generationTask.updateMany({
      where: { shot: { projectId: task.projectId } },
      data: { shotId: null },
    });
    await this.prisma.shotCandidate.deleteMany({
      where: { shot: { projectId: task.projectId } },
    });
    await this.prisma.shot.deleteMany({ where: { projectId: task.projectId } });
    for (const shot of draft.shots) {
      // 自动分镜没有素材上下文：模型推荐 B-roll 时没有可绑定素材，
      // 若原样落库为 BROLL 会导致全片预检「B-roll 未选择素材」而卡死默认流程。
      // 这里降级为 SKILL 信息图（渲染器可程序化出画面），用户仍可在工作台改回 B-roll 并选素材。
      const recommended = String(shot.recommendedSource ?? 'SKILL');
      const effectiveSource: ShotSource = recommended === 'BROLL' ? ShotSource.SKILL : (recommended as ShotSource);
      await this.prisma.shot.create({
        data: {
          projectId: task.projectId,
          ordinal: shot.index,
          scriptText: shot.scriptText,
          startMs: shot.startMs,
          endMs: shot.endMs,
          targetDurationMs: shot.targetDurationMs,
          sourceReference: shot.sourceReference,
          spec: {
            audiencePoint: shot.audiencePoint,
            subject: shot.subject,
            action: shot.action,
            cameraMove: shot.cameraMove,
            onScreenText: shot.onScreenText,
            recommendedSource: shot.recommendedSource,
            effectiveSource,
            recommendationReason: recommendationReasonWithFallback(shot.recommendationReason, recommended),
          } as never,
          candidates: {
            create: {
              source: effectiveSource,
              status: 'READY',
              prompt: { subject: shot.subject, action: shot.action, originalRecommendation: recommended } as never,
            },
          },
        },
      });
    }
    await this.prisma.project.update({
      where: { id: task.projectId },
      data: { stage: ProjectStage.READY_TO_RENDER },
    });
  }

  /** 把无声画面与口播音频合成；复用 ffmpeg 的 run 语义，失败时向上抛出以便回退。 */
  /** 探测音频容器真实时长；分段拼接后的 WAV 可能比各段估算之和多出近 1 秒。 */
  private async probeAudioDurationMs(audioPath: string): Promise<number> {
    const ffmpeg = this.config.get<string>('ffmpegPath') || 'ffmpeg';
    const ffprobe = ffmpeg.replace(/(ffmpeg)(\.exe)?$/i, 'ffprobe$2');
    return new Promise<number>((resolve) => {
      let out = '';
      const child = spawn(ffprobe, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', audioPath.replace(/\\/g, '/')], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
      child.stdout?.on('data', (d) => (out += String(d)));
      child.on('error', () => resolve(0));
      child.on('close', (code) => {
        const sec = Number(out.trim());
        resolve(code === 0 && Number.isFinite(sec) && sec > 0 ? Math.round(sec * 1000) : 0);
      });
    });
  }

  /** 把分段 TTS 的 WAV 拼成一条完整音轨；保留采样率不变，不做重编码损伤。 */
  private async concatWavFiles(files: string[], outputPath: string): Promise<void> {
    if (files.length === 1) {
      await writeFile(outputPath, await readFile(files[0]));
      return;
    }
    const ffmpeg = this.config.get<string>('ffmpegPath') || 'ffmpeg';
    const args = ['-y'];
    for (const f of files) args.push('-i', f.replace(/\\/g, '/'));
    const labels = files.map((_, i) => `[${i}:a]`).join('');
    args.push(
      '-filter_complex', `${labels}concat=n=${files.length}:v=0:a=1[out]`,
      '-map', '[out]',
      '-c:a', 'pcm_s16le',
      outputPath.replace(/\\/g, '/'),
    );
    await new Promise<void>((resolve, reject) => {
      const child = spawn(ffmpeg, args, { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
      let stderr = '';
      child.stderr?.on('data', (d) => (stderr += String(d)));
      child.on('error', reject);
      child.on('close', (code) => code === 0 ? resolve() : reject(new Error(`ffmpeg concat wav failed ${code}: ${stderr.slice(-800)}`)));
    });
  }

  private async muxAudio(videoPath: string, audioPath: string, outputPath: string): Promise<void> {
    const ffmpeg = this.config.get<string>('ffmpegPath') || 'ffmpeg';
    const args = [
      '-y', '-i', videoPath.replace(/\\/g, '/'), '-i', audioPath.replace(/\\/g, '/'),
      '-c:v', 'copy', '-c:a', 'aac', '-b:a', '128k',
      '-shortest', '-movflags', '+faststart', outputPath.replace(/\\/g, '/'),
    ];
    await new Promise<void>((resolve, reject) => {
      const child = spawn(ffmpeg, args, { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
      let stderr = '';
      child.stderr?.on('data', (d) => (stderr += String(d)));
      child.on('error', reject);
      child.on('close', (code) => code === 0 ? resolve() : reject(new Error(`ffmpeg mux failed ${code}: ${stderr.slice(-800)}`)));
    });
  }

  /**
   * 逐镜场景渲染：每个分镜用它自己选的 skill 渲染一段独立场景，再拼成整片。
   * 与整片 explainer 的区别：画面风格随 skill 变化（数字滚动/对比/流程/界面/引言…），
   * 每镜是一个完整的应用场景；没有 skill 参数时用该镜文案现规划一次。
   * 渲染失败的单镜回退成色块底图，不影响整片出片。
   */
  private async renderSceneShots(input: {
    projectId: string;
    workspaceId: string;
    title: string;
    shots: Array<{
      id: string;
      ordinal: number;
      scriptText: string;
      startMs: number;
      endMs: number;
      spec: Record<string, unknown>;
      candidateAssetLocal?: string;
      candidateIsVideo?: boolean;
    }>;
    audioPath: string;
    outputPath: string;
    width: number;
    height: number;
    fps: number;
    /** 配音字级时间戳：字幕只在真实念到那一句时出现，是音画同步的唯一权威时间轴。 */
    words?: WordStamp[];
  }): Promise<{ outputPath: string; durationMs: number; sizeBytes: number; skills: string[] } | null> {
    const skills: string[] = [];
    const runnerShots: RenderShot[] = [];
    let titleCardCount = 0;
    const allowed = new Set(this.runner.listSkills().map((s) => s.code));
    // 单镜不适合整片解说模板；这些交给专门的单镜 skill。
    const singleShotBan = new Set(['narrative.explainer']);

    for (const s of input.shots) {
      const durationMs = Math.max(500, s.endMs - s.startMs);
      const durSec = Math.max(1.5, Math.min(30, durationMs / 1000));
      let skillCode = String(s.spec.skillCode ?? '').trim();
      let skillInputs = (s.spec.skillInputs ?? {}) as Record<string, unknown>;

      // 长镜时长保护：任何 skill 的动画元素都是有限个（2-6 个），播完就静止。
      // 短镜(<8s)元素能铺满；长镜一律改用逐句字幕模板，字幕随口播逐句推进，
      // 保证每秒都有变化（实测 title_card 11.7s 造成 10.5s 空档、flow_steps 9.6s 造成 7.5s 空档）。
      // subtitle_card 本身也有版式动画（章节号/进度条/逐句淡入），不算"千篇一律"。
      if (durSec > 8) {
        const lines = buildSubtitleLines(s.scriptText, durSec);
        skillCode = 'layout.subtitle_card';
        skillInputs = { chapter: String(s.spec.subject ?? '').slice(0, 20) || '要点', lines };
        this.logger.log(`第 ${s.ordinal} 镜 ${durSec.toFixed(1)}s 长镜：${s.spec.skillCode} → subtitle_card（${lines.length} 句铺满）`);
      }

      // 没选/选了整片模板/参数为空 → 用该镜文案现规划，保证每镜都是贴合的专属场景。
      if (!allowed.has(skillCode) || singleShotBan.has(skillCode) || Object.keys(skillInputs).length === 0) {
        try {
          const plan = await this.text.planSkill({
            title: `${input.title} · 第${s.ordinal}镜`,
            content: [s.scriptText, s.spec.subject ? `画面主体：${String(s.spec.subject)}` : ''].filter(Boolean).join('\n'),
            skills: this.runner.listSkills()
              .filter((sk) => !singleShotBan.has(sk.code))
              .map((sk) => ({ code: sk.code, description: sk.description, inputs: sk.inputs, inputDocs: sk.inputDocs })),
          }, { projectId: input.projectId });
          if (allowed.has(plan.skillCode) && !singleShotBan.has(plan.skillCode)) {
            skillCode = plan.skillCode;
            skillInputs = plan.inputs;
          }
        } catch (e) {
          this.logger.warn(`第 ${s.ordinal} 镜 skill 规划失败，用兜底：${(e as Error).message}`);
        }
      }
      if (!allowed.has(skillCode) || singleShotBan.has(skillCode)) {
        // 兜底：按文案特征选一个稳定的单镜 skill。
        skillCode = /[0-9０-９]/.test(s.scriptText) ? 'data_chart.number_counter'
          : /对比|以前|现在|不是|而是/.test(s.scriptText) ? 'layout.compare'
          : 'layout.vertical_subtitle';
        skillInputs = {};
      }

      // 同一个 title_card（大标题）在一支片里出现多次会显得画面重复；
      // 保留第一次作为开场，其余换成章节卡，保持每镜场景各不相同。
      if (skillCode === 'layout.title_card') {
        if (titleCardCount >= 1) {
          const raw = String(s.spec.subject ?? s.scriptText ?? '要点').slice(0, 16);
          skillCode = 'layout.chapter_card';
          skillInputs = {
            kicker: `第 ${s.ordinal} 镜`,
            num: String(s.ordinal).padStart(2, '0'),
            title: [raw.slice(0, 8), raw.slice(8)].filter(Boolean),
            sub: String(s.scriptText ?? '').slice(0, 30),
            total: input.shots.length,
            index: s.ordinal,
          };
          this.logger.log(`第 ${s.ordinal} 镜避免大标题重复：title_card → chapter_card`);
        } else {
          titleCardCount += 1;
        }
      }

      const shotRender: RenderShot = {
        ordinal: s.ordinal,
        scriptText: s.scriptText,
        startMs: s.startMs,
        endMs: s.endMs,
        subject: String(s.spec.subject ?? ''),
        action: String(s.spec.action ?? ''),
        onScreenText: s.spec.onScreenText ? String(s.spec.onScreenText) : undefined,
        mediaIsAgentVisual: true, // skill 场景自带标题/标注，跳过底层色块文字叠加
        // 字幕按真实发声时刻逐句切换：任何 skill 动画提前播完时，字幕仍在跟着口播推进。
        captions: buildCaptionLines(s.scriptText, input.words ?? [], s.startMs, s.endMs, durSec),
      };

      // 已有用户生成的场景画面（SKILL 候选）优先复用，避免重复渲染。
      if (s.candidateAssetLocal) {
        shotRender.mediaLocalPath = s.candidateAssetLocal;
        shotRender.mediaIsVideo = s.candidateIsVideo ?? true;
        skills.push(`${s.ordinal}:${skillCode}(复用)`);
      } else {
        try {
          const execution = await this.runner.run({
            skillCode,
            inputs: skillInputs,
            render: { durationSec: Number(durSec.toFixed(2)), fps: input.fps, width: input.width, height: input.height },
            workspaceId: input.workspaceId,
          });
          if (execution.ok && execution.outputPath) {
            shotRender.mediaLocalPath = execution.outputPath;
            shotRender.mediaIsVideo = true;
            skills.push(`${s.ordinal}:${skillCode}`);
          } else {
            skills.push(`${s.ordinal}:${skillCode}(失败回退)`);
          }
        } catch (e) {
          skills.push(`${s.ordinal}:${skillCode}(异常回退)`);
          this.logger.warn(`第 ${s.ordinal} 镜场景渲染异常：${(e as Error).message}`);
        }
      }
      runnerShots.push(shotRender);
    }

    const rendered = await renderVideo({
      shots: runnerShots,
      audioLocalPath: input.audioPath,
      outputLocalPath: input.outputPath,
      width: input.width,
      height: input.height,
      fps: input.fps,
      fontPath: this.config.get<string>('renderFontPath') || undefined,
    });
    return { ...rendered, skills };
  }

  private async handleRender(task: { id: string; projectId: string | null; inputSnapshot: unknown }) {
    if (!task.projectId) throw new Error('Project missing');
    const project = await this.prisma.project.findUnique({
      where: { id: task.projectId },
      include: { audios: { orderBy: { version: 'desc' }, take: 1 } },
    });
    const audio = project?.audios[0];
    if (!audio) throw new Error('Audio missing');
    const shots = await this.prisma.shot.findMany({
      where: { projectId: task.projectId },
      orderBy: { ordinal: 'asc' },
      include: { candidates: { where: { status: 'READY' }, orderBy: { createdAt: 'desc' }, take: 1, include: { asset: true } } },
    });
    if (shots.length === 0) throw new Error('No shots');

    const workDir = join(tmpdir(), `mv-worker-${randomUUID()}`);
    await mkdir(workDir, { recursive: true });
    const audioPath = join(workDir, 'audio.wav');
    const outputPath = join(workDir, 'output.mp4');
    try {
      // 从 OSS 下载音频到本地（用签名 URL 拉取）
      const audioUrl = await this.storage.createDownloadUrl(audio.objectKey);
      const resp = await fetch(audioUrl);
      if (!resp.ok) throw new Error(`Download audio failed: ${resp.status}`);
      await writeFile(audioPath, Buffer.from(await resp.arrayBuffer()));

      const isVertical = project!.aspectRatio === 'RATIO_9_16';
      const width = isVertical ? mediaDefaults.width : mediaDefaults.height;
      const height = isVertical ? mediaDefaults.height : mediaDefaults.width;

      // 分镜 startMs/endMs 已在 handleStoryboard() 用 TTS 字级时间戳精确对齐。
      // 渲染侧禁止再做比例缩放——缩放会破坏逐句对应关系，是历史上错位的根源。
      const renderShots: RenderShot[] = [];
      for (const s of shots) {
        const spec = (s.spec ?? {}) as Record<string, unknown>;
        const shotRender: RenderShot = {
          ordinal: s.ordinal,
          scriptText: s.scriptText,
          startMs: s.startMs,
          endMs: s.endMs,
          subject: String(spec.subject ?? '要点'),
          action: String(spec.action ?? ''),
          onScreenText: spec.onScreenText ? String(spec.onScreenText) : undefined,
          sourceReference: s.sourceReference,
        };
        const candidate = s.candidates[0];
        if (candidate?.asset) {
          try {
            const cp = (candidate.prompt ?? {}) as Record<string, unknown>;
            // agent 生成的画面自带标题，渲染时跳过 subject/action 叠加
            shotRender.mediaIsAgentVisual = Boolean(cp.skillCode);
            const isVideo = candidate.asset.mimeType.startsWith('video/');
            const ext = isVideo ? '.mp4' : '.png';
            const local = join(workDir, `asset-${s.ordinal}${ext}`);
            const url = await this.storage.createDownloadUrl(candidate.asset.objectKey);
            const resp = await fetch(url);
            if (resp.ok) {
              await writeFile(local, Buffer.from(await resp.arrayBuffer()));
              shotRender.mediaLocalPath = local;
              shotRender.mediaIsVideo = isVideo;
              shotRender.inPointMs = candidate.inPointMs ?? undefined;
              shotRender.playbackRate = candidate.playbackRate ?? undefined;
            } else {
              this.logger.warn(`Failed to download B-roll asset ${candidate.asset.id}: ${resp.status}`);
            }
          } catch (error) {
            this.logger.warn(`B-roll download error: ${(error as Error).message}`);
          }
        }
        renderShots.push(shotRender);
      }
      let result!: { outputPath: string; durationMs: number; sizeBytes: number };
      let visualMode = 'static';

      // 首选：逐镜场景渲染。每镜用它自己选的 skill 画一个独立场景，风格随内容变化，
      // 解决「所有镜头都是同一个 explainer 模板、画面千篇一律」的问题。
      let sceneDone = false;
      try {
        const workspaceId = (await this.prisma.project.findUnique({ where: { id: task.projectId } }))!.workspaceId;
        const sceneResult = await this.renderSceneShots({
          projectId: task.projectId,
          workspaceId,
          title: project!.title,
          shots: shots.map((s) => {
            const spec = (s.spec ?? {}) as Record<string, unknown>;
            const candidate = s.candidates[0];
            return {
              id: s.id,
              ordinal: s.ordinal,
              scriptText: s.scriptText,
              startMs: s.startMs,
              endMs: s.endMs,
              spec,
              // 已有 SKILL 视频候选直接复用作该镜场景，避免重复渲染。
              candidateAssetLocal: candidate?.asset && candidate.asset.mimeType.startsWith('video/')
                ? renderShots.find((r) => r.ordinal === s.ordinal)?.mediaLocalPath
                : undefined,
              candidateIsVideo: true,
            };
          }),
          audioPath,
          outputPath,
          width,
          height,
          fps: mediaDefaults.fps,
          words: ((audio.timeline as { words?: unknown } | null)?.words as Array<{
            text: string; beginTime: number; endTime: number;
          }>) ?? [],
        });
        if (sceneResult) {
          result = sceneResult;
          visualMode = 'scene-skills';
          sceneDone = true;
          this.logger.log(`逐镜场景渲染成功：${sceneResult.skills.join(', ')}`);
        }
      } catch (error) {
        this.logger.warn(`逐镜场景渲染失败，回退整片叙事：${(error as Error).message}`);
      }

      // 兜底 1：整片 explainer 叙事渲染（镜头内按锚点时间逐帧推进）。
      if (!sceneDone) {
        try {
          const narrativeResult = await this.narrative.render({
            projectId: task.projectId,
            workspaceId: (await this.prisma.project.findUnique({ where: { id: task.projectId } }))!.workspaceId,
            title: project!.title,
            width,
            height,
            fps: mediaDefaults.fps,
            shots: shots.map((s, i) => {
              const spec = (s.spec ?? {}) as Record<string, unknown>;
              return {
                index: i + 1,
                scriptText: s.scriptText,
                startMs: s.startMs,
                endMs: s.endMs,
                subject: String(spec.subject ?? '要点'),
                action: String(spec.action ?? ''),
                onScreenText: spec.onScreenText ? String(spec.onScreenText) : undefined,
              };
            }),
            words: ((audio.timeline as { words?: unknown } | null)?.words as Array<{
              text: string; beginTime: number; endTime: number;
            }>) ?? [],
          });
          if (!narrativeResult.ok || !narrativeResult.outputPath) {
            throw new Error(narrativeResult.error ?? '叙事渲染未返回画面');
          }
          await this.muxAudio(narrativeResult.outputPath, audioPath, outputPath);
          const fileStat = await stat(outputPath);
          result = {
            outputPath,
            durationMs: audio.durationMs,
            sizeBytes: fileStat.size,
          };
          visualMode = 'narrative';
          this.logger.log(`叙事画面渲染成功（${narrativeResult.plan?.shots.length ?? shots.length} 镜）`);
        } catch (error) {
          this.logger.warn(`叙事渲染失败，回退逐镜管线：${(error as Error).message}`);
          result = await renderVideo({
            shots: renderShots,
            audioLocalPath: audioPath,
            outputLocalPath: outputPath,
            width,
            height,
            fps: mediaDefaults.fps,
            fontPath: this.config.get<string>('renderFontPath') || undefined,
          });
        }
      }

      const objectKey = `output/${task.projectId}/${randomUUID()}.mp4`;
      const buffer = await readFile(result.outputPath);
      await this.storage.putObject(objectKey, buffer, 'video/mp4');
      await this.prisma.asset.create({
        data: {
          workspaceId: (await this.prisma.project.findUnique({ where: { id: task.projectId } }))!.workspaceId,
          objectKey,
          mimeType: 'video/mp4',
          sizeBytes: result.sizeBytes,
          mediaMeta: { durationMs: result.durationMs, width, height, visualMode } as never,
          status: 'READY',
          sourceArticleId: project!.articleSourceId,
        },
      });
      await this.prisma.project.update({
        where: { id: task.projectId },
        data: { stage: ProjectStage.COMPLETED },
      });
      this.logger.log(`Rendered ${objectKey} (${result.sizeBytes} bytes, ${result.durationMs}ms)`);
    } finally {
      const { rm } = await import('node:fs/promises');
      await rm(workDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }
}

/** 按句子把长口播切成 TTS 安全长度，避免单次请求在 120 秒处截断。 */
function splitForTts(text: string, maxChars = 260): string[] {
  const chunks: string[] = [];
  let current = '';
  const flush = () => {
    if (current.trim()) chunks.push(current.trim());
    current = '';
  };
  for (const paragraph of String(text ?? '').split(/\n+/).map((p) => p.trim()).filter(Boolean)) {
    const sentences = paragraph.match(/[^。！？!?；;]+[。！？!?；;]?/g) ?? [paragraph];
    for (const sentence of sentences) {
      if (current.length + sentence.length > maxChars && current) flush();
      if (sentence.length > maxChars) {
        for (let i = 0; i < sentence.length; i += maxChars) {
          if (current) flush();
          chunks.push(sentence.slice(i, i + maxChars));
        }
        continue;
      }
      current += sentence;
    }
  }
  flush();
  return chunks;
}

function buildTimeline(
  script: ScriptDraft,
  totalDurationMs: number,
): Array<{ text: string; startMs: number; endMs: number }> {
  const paragraphs = script.paragraphs ?? [];
  const weights = paragraphs.map((p) => Math.max(1, p.text.replace(/\s/g, '').length));
  const totalWeight = weights.reduce((sum, w) => sum + w, 0) || 1;
  let cursor = 0;
  return paragraphs.map((p, i) => {
    const startMs = cursor;
    const span = i === paragraphs.length - 1
      ? totalDurationMs - startMs
      : Math.round((weights[i] / totalWeight) * totalDurationMs);
    cursor += span;
    return { text: p.text, startMs, endMs: startMs + span };
  });
}

/**
 * 把一段口播切成逐句字幕，按字数比例铺满镜头时长（秒）。
 * 供长镜从"一次性动画" skill 改造成 subtitle_card 使用，
 * 保证每一秒都有字幕在推进，杜绝画面静止空档。
 */
function splitNarrationSentences(scriptText: string): string[] {
  const parts = String(scriptText || '')
    .split(/[，。；：！？、,;:!?…—]/)
    .map((p) => p.trim())
    .filter((p) => p.length >= 2);
  // 一句太长时按语义连接词再切，避免某一句占满镜头造成画面长时间静止。
  const sentences: string[] = [];
  for (const p of parts) {
    if (p.length <= 16) { sentences.push(p); continue; }
    const sub = p.split(/(?<=[的了也就还而但并且那这])/)
      .map((x) => x.trim()).filter((x) => x.length >= 2);
    if (sub.length >= 2) sentences.push(...sub); else sentences.push(p.slice(0, 20), p.slice(20));
  }
  if (sentences.length < 2) {
    const only = String(scriptText || '要点').trim();
    sentences.splice(0, sentences.length, only.slice(0, Math.ceil(only.length / 2)), only.slice(Math.ceil(only.length / 2)));
  }
  return sentences;
}

function buildSubtitleLines(scriptText: string, durationSec: number): Array<{ start: number; end: number; text: string }> {
  const sentences = splitNarrationSentences(scriptText);
  const weights = sentences.map((t) => Math.max(2, t.length));
  const total = weights.reduce((a, b) => a + b, 0) || 1;
  // 单句时长硬上限：再长的句子也只停 ~2.8s，保证字幕持续推进（画面不静止）。
  const MAX_LINE_SEC = 2.8;
  const lines: Array<{ start: number; end: number; text: string }> = [];
  let cursor = 0;
  sentences.forEach((text, i) => {
    const byWeight = (weights[i] / total) * durationSec;
    const remaining = sentences.length - 1 - i;
    // 给后面的句子留足时间，且单句不超上限。
    const span = i === sentences.length - 1
      ? Math.max(0.4, durationSec - cursor)
      : Math.max(0.6, Math.min(MAX_LINE_SEC, byWeight, (durationSec - cursor) / (remaining + 1) * 1.6));
    const end = Math.min(durationSec, cursor + span);
    lines.push({ start: Number(cursor.toFixed(2)), end: Number(end.toFixed(2)), text: text.slice(0, 40) });
    cursor = end;
  });
  if (lines.length) lines[lines.length - 1].end = Number(durationSec.toFixed(2));
  return splitLongCaptionLines(lines);
}

/** 字幕行硬上限 2.2s：超过就按文字均分成多段，保证画面持续有新内容。 */
function splitLongCaptionLines(lines: Array<{ start: number; end: number; text: string }>): Array<{ start: number; end: number; text: string }> {
  const MAX = 2.2;
  const out: Array<{ start: number; end: number; text: string }> = [];
  for (const line of lines) {
    const span = line.end - line.start;
    if (span <= MAX + 0.05) { out.push(line); continue; }
    const parts = Math.ceil(span / MAX);
    const text = line.text || '';
    for (let j = 0; j < parts; j += 1) {
      const from = Math.floor(j * text.length / parts);
      const to = Math.max(from + 1, Math.floor((j + 1) * text.length / parts));
      out.push({
        start: Number((line.start + span * j / parts).toFixed(2)),
        end: Number((line.start + span * (j + 1) / parts).toFixed(2)),
        text: text.slice(from, to) || text.slice(0, 8),
      });
    }
  }
  return out;
}

/**
 * 整片字幕：优先用字级时间戳定位每一句的真实发声时刻，让字幕与口播严格同步；
 * 定位失败时退回按字数分配。字幕逐句切换，即使 skill 场景动画提前结束，画面仍在变化。
 */
export function buildCaptionLines(
  scriptText: string,
  words: WordStamp[],
  shotStartMs: number,
  shotEndMs: number,
  durationSec: number,
): Array<{ start: number; end: number; text: string }> {
  const sentences = splitNarrationSentences(scriptText);
  if (sentences.length === 0) return [];
  const cleanWords = dedupeWords(words);
  const absolute: Array<number | null> = sentences.map((text) =>
    locatePhraseMs(text, cleanWords, shotStartMs, shotEndMs),
  );

  // 至少命中两句才采信时间戳；时间戳必须单调，避免同一句重复触发造成字幕跳回。
  let last = shotStartMs;
  let hits = 0;
  const usable = absolute.map((ms) => {
    if (ms === null || ms < last + 120) return null;
    last = ms;
    hits += 1;
    return ms;
  });
  if (hits < 2 || usable[0] === null) return buildSubtitleLines(scriptText, durationSec);

  const starts = usable.map((ms, i) => {
    if (ms !== null) return (ms - shotStartMs) / 1000;
    const prev = usable.slice(0, i).reverse().find((v) => v !== null);
    const next = usable.slice(i + 1).find((v) => v !== null);
    if (prev !== null && prev !== undefined && next !== null && next !== undefined) return ((prev + next) / 2 - shotStartMs) / 1000;
    if (prev !== null && prev !== undefined) return Math.min(durationSec - 0.4, (prev - shotStartMs) / 1000 + 1.2);
    return Math.min(durationSec - 0.4, 0.3 + i * 1.2);
  });

  return splitLongCaptionLines(sentences.map((text, i) => {
    const start = Number(Math.min(durationSec - 0.4, Math.max(0, starts[i])).toFixed(2));
    const nextStart = i + 1 < starts.length ? starts[i + 1] : durationSec;
    const end = Number(Math.min(durationSec, Math.max(start + 0.5, nextStart)).toFixed(2));
    return { start, end, text: text.slice(0, 40) };
  }));
}
