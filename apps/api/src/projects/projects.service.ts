import { Injectable } from '@nestjs/common';
import {
  AspectRatio,
  AssetStatus,
  DeletionStatus,
  ProjectStage,
  ScriptMode,
  ShotSource,
  TaskStatus,
  TaskType,
} from '@prisma/client';
import { createHash, randomUUID } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service';
import { AppError, ErrorCode } from '../common/errors';
import { CreditsService } from '../credits/credits.service';
import { CreditRulesService } from '../credits/credit-rules.service';
import { lifecycleRetention, usageLimits } from '../config/defaults';
import { CreateProjectDto, SaveScriptDto, SelectCandidateDto, UpdateShotDto } from './dto';

@Injectable()
export class ProjectsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly credits: CreditsService,
    private readonly rules: CreditRulesService,
  ) {}

  private async ownProject(workspaceId: string, projectId: string) {
    const project = await this.prisma.project.findFirst({
      where: { id: projectId, workspaceId, deletedAt: null },
    });
    if (!project) {
      throw new AppError(ErrorCode.NOT_FOUND, 'Project not found', 404);
    }
    return project;
  }

  async list(workspaceId: string) {
    const projects = await this.prisma.project.findMany({
      where: { workspaceId, deletedAt: null },
      orderBy: { updatedAt: 'desc' },
      select: {
        id: true,
        title: true,
        stage: true,
        scriptMode: true,
        aspectRatio: true,
        articleSourceId: true,
        createdAt: true,
        updatedAt: true,
      },
    });
    // 一次性取回本工作区所有成片，按 sourceArticleId 匹配，避免 N+1 查询。
    // 注意：Agent 生成的单镜画面 sourceArticleId 为空，不会被误判为成片。
    const outputs = await this.prisma.asset.findMany({
      where: {
        workspaceId,
        mimeType: 'video/mp4',
        status: 'READY',
        deletedAt: null,
        objectKey: { startsWith: 'output/' },
      },
      select: { sourceArticleId: true },
    });
    const readyArticleIds = new Set(outputs.map((a) => a.sourceArticleId).filter(Boolean));
    return projects.map((project) => ({
      ...project,
      hasOutput: project.articleSourceId ? readyArticleIds.has(project.articleSourceId) : false,
    }));
  }

  async detail(workspaceId: string, projectId: string) {
    const project = await this.prisma.project.findFirst({
      where: { id: projectId, workspaceId, deletedAt: null },
      include: {
        articleSource: true,
        scripts: { orderBy: { version: 'desc' }, take: 1 },
        audios: { orderBy: { version: 'desc' }, take: 1 },
        shots: { orderBy: { ordinal: 'asc' }, include: { candidates: true } },
        tasks: { orderBy: { createdAt: 'desc' }, take: 20 },
      },
    });
    if (!project) {
      throw new AppError(ErrorCode.NOT_FOUND, 'Project not found', 404);
    }
    const audio = project.audios[0];
    let audioUrl: string | null = null;
    // 下载 URL 由前端按需换取，这里不返回签名地址，避免过期
    return {
      ...project,
      audioObjectKey: audio?.objectKey ?? null,
      audioDurationMs: audio?.durationMs ?? null,
    };
  }

  /**
   * 轻量进度快照：工作台只用它做 2 秒轮询，拿到 revision 变化才拉全量详情。
   * 之前每 2.5 秒拉一次 detail（含全部 shots/candidates/tasks + 签名 URL），
   * 长时间渲染时会持续产生大响应和数据库压力，用户端也会因为整块 setState 卡顿。
   */
  async progress(workspaceId: string, projectId: string) {
    const project = await this.prisma.project.findFirst({
      where: { id: projectId, workspaceId, deletedAt: null },
      select: {
        id: true,
        stage: true,
        updatedAt: true,
        articleSourceId: true,
        scripts: { orderBy: { version: 'desc' }, take: 1, select: { id: true, version: true, createdAt: true } },
        audios: { orderBy: { version: 'desc' }, take: 1, select: { id: true, version: true, createdAt: true } },
        shots: { select: { confirmed: true } },
        tasks: {
          orderBy: { createdAt: 'desc' },
          take: 10,
          select: {
            id: true, type: true, status: true, errorCode: true, errorMessage: true,
            createdAt: true, updatedAt: true,
          },
        },
      },
    });
    if (!project) {
      throw new AppError(ErrorCode.NOT_FOUND, 'Project not found', 404);
    }

    const active = project.tasks.find((t) => t.status === TaskStatus.QUEUED || t.status === TaskStatus.RUNNING) ?? null;
    const failed = active ? null : project.tasks.find((t) => t.status === TaskStatus.FAILED) ?? null;
    const output = project.articleSourceId
      ? await this.prisma.asset.findFirst({
          where: {
            workspaceId,
            sourceArticleId: project.articleSourceId,
            mimeType: 'video/mp4',
            status: AssetStatus.READY,
            objectKey: { startsWith: 'output/' },
            deletedAt: null,
          },
          select: { id: true },
          orderBy: { createdAt: 'desc' },
        })
      : null;

    // 排队位置：只看还没开跑的任务，给用户一个「前面还有几个」的直观量级。
    const queuePosition = active?.status === TaskStatus.QUEUED
      ? await this.prisma.generationTask.count({
          where: { status: TaskStatus.QUEUED, createdAt: { lte: active.createdAt } },
        })
      : 0;

    const revisionSource = [
      project.stage,
      project.updatedAt.toISOString(),
      active ? `${active.id}:${active.status}:${active.updatedAt.toISOString()}` : '',
      failed?.id ?? '',
      project.scripts[0] ? `${project.scripts[0].version}:${project.scripts[0].createdAt.toISOString()}` : '',
      project.audios[0] ? `${project.audios[0].version}:${project.audios[0].createdAt.toISOString()}` : '',
      `${project.shots.length}:${project.shots.filter((s) => s.confirmed).length}`,
      output?.id ?? '',
    ].join('|');
    const revision = createHash('sha1').update(revisionSource).digest('hex').slice(0, 16);

    const latestTaskUpdate = project.tasks.reduce(
      (max, t) => (t.updatedAt.getTime() > max ? t.updatedAt.getTime() : max),
      project.updatedAt.getTime(),
    );

    return {
      revision,
      stage: project.stage,
      progress: progressByStage(project.stage as ProjectStage),
      activeTask: active
        ? {
            id: active.id,
            type: active.type,
            status: active.status,
            createdAt: active.createdAt.toISOString(),
            updatedAt: active.updatedAt.toISOString(),
          }
        : null,
      failedTask: failed
        ? {
            id: failed.id,
            type: failed.type,
            errorCode: failed.errorCode,
            errorMessage: failed.errorMessage,
            createdAt: failed.createdAt.toISOString(),
          }
        : null,
      queuePosition,
      scriptVersion: project.scripts[0]?.version ?? 0,
      audioVersion: project.audios[0]?.version ?? 0,
      shotCount: project.shots.length,
      confirmedCount: project.shots.filter((s) => s.confirmed).length,
      hasOutput: Boolean(output),
      updatedAt: new Date(latestTaskUpdate).toISOString(),
    };
  }

  /** 导入正文创建项目。创建即扣「文章理解」积分，异步任务在 Worker 内执行。 */
  async create(workspaceId: string, dto: CreateProjectDto) {
    const content = dto.content.trim();
    if (content.length === 0) {
      throw new AppError(ErrorCode.INVALID_INPUT, '正文不能为空', 400);
    }
    if (content.length > usageLimits.maxArticleChars) {
      throw new AppError(
        ErrorCode.INVALID_INPUT,
        `正文超过 ${usageLimits.maxArticleChars} 字上限`,
        400,
      );
    }

    const project = await this.prisma.$transaction(async (tx) => {
      const source = await tx.articleSource.create({
        data: {
          workspaceId,
          sourceType: dto.sourceUrl ? 'URL' : 'PASTED_TEXT',
          url: dto.sourceUrl,
          title: dto.title.trim(),
          contentText: content,
        },
      });
      return tx.project.create({
        data: {
          workspaceId,
          title: dto.title.trim(),
          articleSourceId: source.id,
          scriptMode: dto.scriptMode ?? ScriptMode.AI_ADAPTED,
          aspectRatio: dto.aspectRatio ?? AspectRatio.RATIO_9_16,
          stage: ProjectStage.CONTENT_PENDING,
        },
      });
    });

    const task = await this.createTask({
      workspaceId,
      projectId: project.id,
      type: TaskType.ARTICLE_ANALYZE,
      cost: await this.rules.operation("ARTICLE_ANALYZE"),
      input: { articleSourceId: project.articleSourceId },
    });
    return { project, task };
  }

  /** 生成口播稿（异步）。原文模式使用原文，AI 改编模式由模型改写。 */
  async generateScript(workspaceId: string, projectId: string) {
    const project = await this.ownProject(workspaceId, projectId);
    if (project.scriptMode === ScriptMode.ORIGINAL) {
      // 原文模式：直接从 ArticleSource 生成一版口播稿，不调用模型
      const source = await this.prisma.articleSource.findUnique({
        where: { id: project.articleSourceId! },
      });
      if (!source) {
        throw new AppError(ErrorCode.INVALID_STATE, '原文缺失', 409);
      }
      const content = source.contentText;
      const paragraphs = content
        .split(/\n+/)
        .map((p) => p.trim())
        .filter(Boolean)
        .map((text, i) => ({
          kind: i === 0 ? 'opening' : i === content.split(/\n+/).length - 1 ? 'ending' : 'body',
          text,
          sourceReference: text.slice(0, 40),
          markedAsModelAdded: false,
        }));
      const version = await this.nextScriptVersion(projectId);
      await this.prisma.scriptDraft.create({
        data: {
          projectId,
          mode: ScriptMode.ORIGINAL,
          version,
          content: { paragraphs, angle: '原文模式', promise: '逐字还原原文', audienceQuestion: '' } as never,
          estimatedDurationSec: estimateDurationSec(content),
        },
      });
      await this.prisma.project.update({
        where: { id: projectId },
        data: { stage: ProjectStage.AUDIO_PENDING, currentScriptId: null },
      });
      return { mode: 'ORIGINAL', paragraphs };
    }

    const analysis = await this.prisma.generationTask.findFirst({
      where: { projectId, type: TaskType.ARTICLE_ANALYZE, status: TaskStatus.SUCCEEDED },
      orderBy: { createdAt: 'desc' },
    });
    if (!analysis) {
      throw new AppError(ErrorCode.INVALID_STATE, '文章解析尚未完成，请稍后再试', 409);
    }
    const task = await this.createTask({
      workspaceId,
      projectId,
      type: TaskType.SCRIPT_GENERATE,
      cost: await this.rules.operation("SCRIPT_GENERATE"),
      input: { analysisTaskId: analysis.id },
    });
    return { mode: 'AI_ADAPTED', task };
  }

  /** 保存用户编辑后的口播稿，生成新版本，不重复扣费。 */
  async saveScript(workspaceId: string, projectId: string, dto: SaveScriptDto) {
    await this.ownProject(workspaceId, projectId);
    if (dto.paragraphs.length === 0) {
      throw new AppError(ErrorCode.INVALID_INPUT, '口播稿不能为空', 400);
    }
    const version = await this.nextScriptVersion(projectId);
    const fullText = dto.paragraphs.map((p) => p.text).join('\n');
    const script = await this.prisma.scriptDraft.create({
      data: {
        projectId,
        mode: ScriptMode.AI_ADAPTED,
        version,
        content: {
          paragraphs: dto.paragraphs,
          angle: '用户编辑',
          promise: '',
          audienceQuestion: '',
        } as never,
        estimatedDurationSec: estimateDurationSec(fullText),
      },
    });
    await this.prisma.project.update({
      where: { id: projectId },
      data: { stage: ProjectStage.AUDIO_PENDING, currentScriptId: script.id },
    });
    return script;
  }

  /** 生成音频（异步）。使用当前口播稿。 */
  async generateAudio(workspaceId: string, projectId: string, voice?: string) {
    const project = await this.ownProject(workspaceId, projectId);
    const scriptId = project.currentScriptId ??
      (await this.prisma.scriptDraft.findFirst({
        where: { projectId },
        orderBy: { version: 'desc' },
        select: { id: true },
      }))?.id;
    if (!scriptId) {
      throw new AppError(ErrorCode.INVALID_STATE, '请先生成口播稿', 409);
    }
    const script = await this.prisma.scriptDraft.findUnique({ where: { id: scriptId } });
    const text = extractScriptText(script!.content);
    const chars = Math.max(1, text.replace(/\s/g, '').length);
    const cost = Math.max(
      await this.rules.operation("TTS_FULL_MINIMUM"),
      Math.ceil((chars / 1000) * await this.rules.operation("TTS_FULL_PER_1000_CHARS")),
    );
    const task = await this.createTask({
      workspaceId,
      projectId,
      type: TaskType.TTS_FULL,
      cost,
      input: { scriptId, voice: voice ?? null },
    });
    return task;
  }

  /** 生成分镜（异步）。依赖已完成的音频时间轴。 */
  async generateStoryboard(workspaceId: string, projectId: string) {
    const project = await this.ownProject(workspaceId, projectId);
    const audio = await this.prisma.audioTrack.findFirst({
      where: { projectId },
      orderBy: { version: 'desc' },
    });
    if (!audio) {
      throw new AppError(ErrorCode.INVALID_STATE, '请先生成音频', 409);
    }
    const task = await this.createTask({
      workspaceId,
      projectId,
      type: TaskType.STORYBOARD_PLAN,
      cost: await this.rules.operation("STORYBOARD_PLAN"),
      input: { audioId: audio.id, aspectRatio: project.aspectRatio },
    });
    return task;
  }

  /** 编辑或确认单个镜头。确认后重新计算连续性。 */
  async updateShot(workspaceId: string, projectId: string, shotId: string, dto: UpdateShotDto) {
    await this.ownProject(workspaceId, projectId);
    const shot = await this.prisma.shot.findFirst({ where: { id: shotId, projectId } });
    if (!shot) {
      throw new AppError(ErrorCode.NOT_FOUND, '镜头不存在', 404);
    }
    const spec = (shot.spec ?? {}) as Record<string, unknown>;
    if (dto.subject !== undefined) spec.subject = dto.subject;
    if (dto.action !== undefined) spec.action = dto.action;
    if (dto.onScreenText !== undefined) spec.onScreenText = dto.onScreenText;
    // 用户或 Agent 为该镜选定的画面 Skill，落库持久化：刷新/重进页面不丢，也不联动其它镜头
    if (dto.skillCode !== undefined) spec.skillCode = dto.skillCode;
    if (dto.visualSpec !== undefined) {
      const previous = (spec.visualSpec ?? {}) as Record<string, unknown>;
      spec.visualSpec = { ...previous, ...dto.visualSpec };
      // 用户改过的锚点按定义就是认过的；原文中含有才算真的接地。
      const anchor = String((spec.visualSpec as Record<string, unknown>).anchor ?? '');
      spec.anchorOk = anchor.length > 0 && String(dto.scriptText ?? shot.scriptText ?? '').includes(anchor);
    }

    const updated = await this.prisma.shot.update({
      where: { id: shotId },
      data: {
        scriptText: dto.scriptText ?? shot.scriptText,
        startMs: dto.startMs ?? shot.startMs,
        endMs: dto.endMs ?? shot.endMs,
        spec: spec as never,
        confirmed: dto.confirmed ?? shot.confirmed,
      },
    });
    await this.prisma.project.update({
      where: { id: projectId },
      data: { stage: ProjectStage.READY_TO_RENDER },
    });
    return updated;
  }

  /** 只保存某镜选定的 Skill，不推进 stage、不影响其它镜头。用于 Agent 自动规划/用户手动切换。 */
  async setShotSkill(
    workspaceId: string,
    projectId: string,
    shotId: string,
    skillCode: string,
    extra?: {
      inputs?: Record<string, unknown>;
      reason?: string;
      confidence?: number;
      visualSpec?: Record<string, unknown>;
      anchorOk?: boolean;
      numberGrounding?: boolean;
      diversityAdjusted?: boolean;
    },
  ) {
    await this.ownProject(workspaceId, projectId);
    const shot = await this.prisma.shot.findFirst({ where: { id: shotId, projectId } });
    if (!shot) throw new AppError(ErrorCode.NOT_FOUND, '镜头不存在', 404);
    const spec = (shot.spec ?? {}) as Record<string, unknown>;
    spec.skillCode = skillCode;
    // 完整规划（参数+理由）也落库：渲染时直接用，不必再调一次模型，
    // 且用户看到的预览参数与最终成片完全一致。
    if (extra?.inputs) spec.skillInputs = extra.inputs;
    if (extra?.reason) spec.skillReason = extra.reason;
    if (typeof extra?.confidence === 'number') spec.skillConfidence = extra.confidence;
    // 结构化画面契约 + 接地结果落库，渲染前确认页和质检都直接读它。
    if (extra?.visualSpec) spec.visualSpec = extra.visualSpec;
    if (typeof extra?.anchorOk === 'boolean') spec.anchorOk = extra.anchorOk;
    if (typeof extra?.numberGrounding === 'boolean') spec.numberGrounding = extra.numberGrounding;
    if (typeof extra?.diversityAdjusted === 'boolean') spec.diversityAdjusted = extra.diversityAdjusted;
    return this.prisma.shot.update({
      where: { id: shotId },
      data: { spec: spec as never },
    });
  }

  /** 为单个镜头选择/切换画面来源方式（Skill / B-roll / 文生视频），并创建对应候选。 */
  async selectCandidate(workspaceId: string, projectId: string, shotId: string, dto: SelectCandidateDto) {
    await this.ownProject(workspaceId, projectId);
    const shot = await this.prisma.shot.findFirst({ where: { id: shotId, projectId } });
    if (!shot) throw new AppError(ErrorCode.NOT_FOUND, '镜头不存在', 404);

    let assetId: string | undefined;
    let inPointMs: number | undefined;
    let outPointMs: number | undefined;
    let playbackRate: number | undefined;

    if (dto.source === ShotSource.BROLL) {
      if (!dto.assetId) throw new AppError(ErrorCode.INVALID_INPUT, 'B-roll 必须选择素材', 400);
      const asset = await this.prisma.asset.findFirst({
        where: { id: dto.assetId, workspaceId, deletedAt: null, status: AssetStatus.READY },
      });
      if (!asset) throw new AppError(ErrorCode.NOT_FOUND, '素材不存在或不可用', 404);
      if (!asset.licenseDeclared) {
        throw new AppError(ErrorCode.INVALID_STATE, '该素材未声明使用权，不能锁定为镜头', 409);
      }
      assetId = asset.id;
      const target = shot.targetDurationMs;
      const meta = (asset.mediaMeta ?? {}) as { durationMs?: number };
      const isVideo = asset.mimeType.startsWith('video/');
      if (isVideo && meta.durationMs && meta.durationMs > 0) {
        if (meta.durationMs > target) {
          // 长视频：要求用户给出与目标等长的剪辑区间
          if (dto.inPointMs === undefined || dto.outPointMs === undefined) {
            throw new AppError(ErrorCode.INVALID_INPUT, '素材长于镜头，请提供剪辑入点和出点', 400);
          }
          if (dto.outPointMs - dto.inPointMs !== target) {
            throw new AppError(ErrorCode.INVALID_INPUT, `剪辑区间必须等于镜头时长 ${target}ms`, 400);
          }
          inPointMs = dto.inPointMs;
          outPointMs = dto.outPointMs;
        } else if (meta.durationMs < target) {
          // 短视频：自动慢放
          playbackRate = meta.durationMs / target;
        }
      }
    }

    // 旧候选标记为已替换
    await this.prisma.shotCandidate.updateMany({
      where: { shotId, status: { in: ['PROPOSED', 'READY'] } },
      data: { status: 'REPLACED' },
    });
    const candidate = await this.prisma.shotCandidate.create({
      data: {
        shotId,
        source: dto.source,
        assetId,
        inPointMs,
        outPointMs,
        playbackRate,
        prompt: { prompt: dto.prompt, skillCode: dto.skillCode, modelCode: dto.modelCode } as never,
        status: 'READY',
      },
    });
    await this.prisma.shot.update({
      where: { id: shotId },
      data: { confirmed: false },
    });
    return candidate;
  }

  /** 单镜确认/锁定。 */
  async confirmShot(workspaceId: string, projectId: string, shotId: string) {
    await this.ownProject(workspaceId, projectId);
    const shot = await this.prisma.shot.findFirst({
      where: { id: shotId, projectId },
      include: { candidates: { where: { status: 'READY' }, orderBy: { createdAt: 'desc' } } },
    });
    if (!shot) throw new AppError(ErrorCode.NOT_FOUND, '镜头不存在', 404);
    if (shot.candidates.length === 0) {
      throw new AppError(ErrorCode.INVALID_STATE, '该镜头尚无可用画面候选', 409);
    }
    const confirmed = await this.prisma.shot.update({
      where: { id: shotId },
      data: { confirmed: true },
    });
    return confirmed;
  }

  /** 全片预检：列出未完成项、预计时长/费用，未通过则不允许渲染。 */
  async preflight(workspaceId: string, projectId: string) {
    await this.ownProject(workspaceId, projectId);
    const project = await this.prisma.project.findUnique({
      where: { id: projectId },
      include: { audios: { orderBy: { version: 'desc' }, take: 1 } },
    });
    const shots = await this.prisma.shot.findMany({
      where: { projectId },
      orderBy: { ordinal: 'asc' },
      include: { candidates: { where: { status: 'READY' } } },
    });
    const issues: Array<{ shotOrdinal?: number; reason: string }> = [];
    if (!project?.currentAudioId || project.audios.length === 0) {
      issues.push({ reason: '尚未生成并确认配音音轨' });
    }
    if (shots.length === 0) issues.push({ reason: '尚未生成分镜' });
    for (const shot of shots) {
      if (!shot.confirmed) issues.push({ shotOrdinal: shot.ordinal, reason: '镜头未确认' });
      if (shot.candidates.length === 0) {
        issues.push({ shotOrdinal: shot.ordinal, reason: '镜头缺少可用画面候选' });
      } else {
        const c = shot.candidates[0];
        if (c.source === ShotSource.BROLL && !c.assetId) {
          issues.push({ shotOrdinal: shot.ordinal, reason: 'B-roll 镜头未选择素材' });
        }
      }
    }
    const durationSec = shots.length
      ? Math.ceil((shots[shots.length - 1].endMs - shots[0].startMs) / 1000)
      : 0;
    const renderCost = Math.max(await this.rules.operation("RENDER_MINIMUM"), Math.ceil(durationSec / 60) * await this.rules.operation("RENDER_PER_MINUTE"));
    const balance = await this.credits.available(workspaceId);
    return {
      passed: issues.length === 0,
      issues,
      shotCount: shots.length,
      durationSec,
      aspectRatio: project?.aspectRatio,
      estimate: { renderCredits: renderCost, availableCredits: balance, enough: balance >= renderCost },
    };
  }

  /** 发起渲染（异步）。所有镜头需已存在。 */
  async render(workspaceId: string, projectId: string) {
    const preflight = await this.preflight(workspaceId, projectId);
    if (!preflight.passed) {
      throw new AppError(ErrorCode.INVALID_STATE, `全片预检未通过：${preflight.issues[0]?.reason ?? '存在未完成项'}`, 409);
    }
    if (!preflight.estimate.enough) {
      throw new AppError(ErrorCode.INSUFFICIENT_CREDITS, '可用积分不足，请先购买', 402);
    }
    const project = await this.ownProject(workspaceId, projectId);
    const shots = await this.prisma.shot.findMany({ where: { projectId }, orderBy: { ordinal: 'asc' } });
    const durationSec = Math.ceil((shots[shots.length - 1].endMs - shots[0].startMs) / 1000);
    if (durationSec > usageLimits.maxVideoDurationSec) {
      throw new AppError(ErrorCode.INVALID_INPUT, '成片时长超过上限', 400);
    }
    const cost = Math.max(await this.rules.operation("RENDER_MINIMUM"), Math.ceil(durationSec / 60) * await this.rules.operation("RENDER_PER_MINUTE"));
    const task = await this.createTask({
      workspaceId,
      projectId,
      type: TaskType.RENDER,
      cost,
      input: { aspectRatio: project.aspectRatio },
    });
    return task;
  }

  /** 换取音频/成片的临时下载 URL。 */
  async signedUrl(workspaceId: string, projectId: string, kind: 'audio' | 'output') {
    const project = await this.ownProject(workspaceId, projectId);
    if (kind === 'audio') {
      const audio = await this.prisma.audioTrack.findFirst({
        where: { projectId },
        orderBy: { version: 'desc' },
      });
      return { objectKey: audio?.objectKey ?? null };
    }
    const output = await this.prisma.asset.findFirst({
      where: {
        workspaceId,
        sourceArticleId: project.articleSourceId,
        mimeType: 'video/mp4',
        status: 'READY',
        objectKey: { startsWith: 'output/' },
      },
      orderBy: { createdAt: 'desc' },
    });
    return { objectKey: output?.objectKey ?? null };
  }

  async listTasks(workspaceId: string, projectId: string) {
    await this.ownProject(workspaceId, projectId);
    return this.prisma.generationTask.findMany({
      where: { projectId, workspaceId },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        type: true,
        status: true,
        errorCode: true,
        errorMessage: true,
        creditsReserved: true,
        creditsSettled: true,
        createdAt: true,
        updatedAt: true,
      },
    });
  }

  /** 为音色试听创建一个独立任务容器（无项目归属），用于承载预占账本。 */
  async createPreviewTask(workspaceId: string, text: string) {
    return this.prisma.generationTask.create({
      data: {
        workspaceId,
        type: TaskType.TTS_PREVIEW,
        status: TaskStatus.RUNNING,
        idempotencyKey: randomUUID(),
        inputSnapshot: { text: text.slice(0, 500) } as never,
      },
    });
  }

  /** 创建任务 + 原子预占积分 + 写 Outbox，返回任务。 */
  private async createTask(params: {
    workspaceId: string;
    projectId: string;
    type: TaskType;
    cost: number;
    input: Record<string, unknown>;
  }) {
    const idempotencyKey = randomUUID();
    const task = await this.prisma.generationTask.create({
      data: {
        workspaceId: params.workspaceId,
        projectId: params.projectId,
        type: params.type,
        status: TaskStatus.QUEUED,
        idempotencyKey,
        inputSnapshot: params.input as never,
      },
    });
    try {
      await this.credits.reserve({
        workspaceId: params.workspaceId,
        taskId: task.id,
        amount: params.cost,
        reason: `${params.type} 预占`,
      });
    } catch (error) {
      await this.prisma.generationTask.update({
        where: { id: task.id },
        data: { status: TaskStatus.FAILED, errorCode: 'INSUFFICIENT_CREDITS', errorMessage: (error as Error).message },
      });
      throw error;
    }
    await this.prisma.outboxEvent.create({
      data: {
        aggregateType: 'GenerationTask',
        aggregateId: task.id,
        eventType: params.type,
        payload: { taskId: task.id, input: params.input } as never,
      },
    });
    await this.prisma.project.update({
      where: { id: params.projectId },
      data: { stage: stageForTask(params.type) },
    });
    return task;
  }

  /**
   * 删除项目（软删，保留 30 天可恢复）。
   * deleteAssets=true 时，把「只被本项目引用」的素材一并软删并登记删除任务；
   * 被其它项目共用的素材一律跳过，避免误删别人还在用的素材。
   */
  async remove(workspaceId: string, projectId: string, deleteAssets = false) {
    await this.ownProject(workspaceId, projectId);

    return this.prisma.$transaction(async (tx) => {
      const now = new Date();

      // 收集本项目镜头候选引用的素材，并排除仍被其它项目引用的
      let deletedAssets = 0;
      let skippedAssets = 0;
      if (deleteAssets) {
        const candidates = await tx.shotCandidate.findMany({
          where: { shot: { projectId } },
          select: { assetId: true },
        });
        const assetIds = Array.from(new Set(candidates.map((c) => c.assetId).filter((id): id is string => Boolean(id))));
        for (const assetId of assetIds) {
          // 其它项目（含其它镜头）是否还在用这个素材
          const otherRefs = await tx.shotCandidate.count({
            where: { assetId, shot: { projectId: { not: projectId } } },
          });
          const asset = await tx.asset.findFirst({
            where: { id: assetId, workspaceId, deletedAt: null },
            select: { id: true },
          });
          if (!asset || otherRefs > 0) {
            skippedAssets += 1;
            continue;
          }
          await tx.asset.update({
            where: { id: assetId },
            data: { deletedAt: now, status: AssetStatus.DELETING },
          });
          await tx.dataDeletionTask.create({
            data: {
              workspaceId,
              targetType: 'Asset',
              targetId: assetId,
              projectId,
              status: DeletionStatus.PENDING,
              scheduledAt: new Date(now.getTime() + lifecycleRetention.softDeleteWindowDays * 24 * 60 * 60 * 1000),
            },
          });
          deletedAssets += 1;
        }
      }

      // 取消该项目尚未完成的任务，避免删除后 worker 继续处理产生孤儿数据
      await tx.generationTask.updateMany({
        where: { projectId, status: { in: [TaskStatus.QUEUED, TaskStatus.RUNNING] } },
        data: { status: TaskStatus.CANCELLED },
      });

      // 项目本体软删，并登记删除任务（与素材删除共用可恢复机制）
      await tx.project.update({
        where: { id: projectId },
        data: { deletedAt: now },
      });
      await tx.dataDeletionTask.create({
        data: {
          workspaceId,
          targetType: 'Project',
          targetId: projectId,
          projectId,
          status: DeletionStatus.PENDING,
          scheduledAt: new Date(now.getTime() + lifecycleRetention.softDeleteWindowDays * 24 * 60 * 60 * 1000),
        },
      });

      return { success: true as const, deletedAssets, skippedAssets };
    });
  }

  private async nextScriptVersion(projectId: string): Promise<number> {
    const agg = await this.prisma.scriptDraft.aggregate({
      where: { projectId },
      _max: { version: true },
    });
    return (agg._max.version ?? 0) + 1;
  }
}

/** 阶段进度百分比：只用于进度条观感，不代表精确完成度。 */
function progressByStage(stage: ProjectStage): number {
  switch (stage) {
    case ProjectStage.COMPLETED: return 100;
    case ProjectStage.QC_PENDING: return 95;
    case ProjectStage.RENDERING: return 88;
    case ProjectStage.READY_TO_RENDER: return 76;
    case ProjectStage.STORYBOARD_PENDING: return 58;
    case ProjectStage.AUDIO_PENDING: return 40;
    case ProjectStage.CONTENT_PENDING: return 20;
    case ProjectStage.IMPORTING: return 8;
    case ProjectStage.PARTIAL_FAILED: return 60;
    default: return 0;
  }
}

function stageForTask(type: TaskType): ProjectStage {
  switch (type) {
    case TaskType.ARTICLE_ANALYZE:
      return ProjectStage.IMPORTING;
    case TaskType.SCRIPT_GENERATE:
      return ProjectStage.CONTENT_PENDING;
    case TaskType.TTS_FULL:
      return ProjectStage.AUDIO_PENDING;
    case TaskType.STORYBOARD_PLAN:
    case TaskType.SKILL_RUN:
    case TaskType.BROLL_PROCESS:
    case TaskType.VIDEO_GENERATE:
      return ProjectStage.STORYBOARD_PENDING;
    case TaskType.RENDER:
      return ProjectStage.RENDERING;
    default:
      return ProjectStage.DRAFT;
  }
}

function estimateDurationSec(text: string): number {
  // 中文约 4-5 字/秒
  return Math.max(1, Math.ceil(text.replace(/\s/g, '').length / 4.5));
}

function extractScriptText(content: unknown): string {
  const obj = content as { paragraphs?: Array<{ text?: string }> };
  return (obj.paragraphs ?? []).map((p) => p.text ?? '').filter(Boolean).join('\n');
}
