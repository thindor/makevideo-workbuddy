import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Project, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { StorageProvider } from '../providers/storage.provider';
import { AppError, ErrorCode } from '../common/errors';

const EXPORT_KINDS = ['srt', 'script', 'storyboard', 'manifest', 'covers'] as const;
export type ExportKind = (typeof EXPORT_KINDS)[number];

export interface ExportContent {
  contentType: string;
  fileName: string;
  body: string;
}

interface Paragraph {
  kind: string;
  text: string;
  sourceReference?: string;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function formatSrtTime(ms: number): string {
  const safe = Math.max(0, Math.floor(Number.isFinite(ms) ? ms : 0));
  const hours = Math.floor(safe / 3_600_000);
  const minutes = Math.floor((safe % 3_600_000) / 60_000);
  const seconds = Math.floor((safe % 60_000) / 1000);
  const millis = safe % 1000;
  const pad = (value: number, width = 2) => String(value).padStart(width, '0');
  return `${pad(hours)}:${pad(minutes)}:${pad(seconds)},${pad(millis, 3)}`;
}

function safeFileName(title: string): string {
  return title.replace(/[\\/:*?"<>|\r\n]/g, '_').trim().slice(0, 80) || '项目';
}

function escapeCell(value: string): string {
  return value.replace(/\|/g, '\\|').replace(/\r?\n/g, '<br>');
}

@Injectable()
export class ExportsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageProvider,
    private readonly config: ConfigService,
  ) {}

  /** 导出中心：列出该项目当前可用的导出项。 */
  async list(workspaceId: string, projectId: string) {
    const project = await this.ownProject(workspaceId, projectId);
    const [shots, scriptCount, mp4, cover] = await Promise.all([
      this.prisma.shot.count({ where: { projectId } }),
      this.prisma.scriptDraft.count({ where: { projectId } }),
      this.findRenderedVideo(workspaceId, project),
      this.findProjectImageAsset(workspaceId, project),
    ]);
    return {
      projectId: project.id,
      title: project.title,
      items: [
        { kind: 'mp4', name: '成片 MP4', available: !!mp4, objectKey: mp4?.objectKey ?? null },
        { kind: 'srt', name: '字幕 SRT', available: shots > 0 },
        { kind: 'script', name: '口播稿 Markdown', available: scriptCount > 0 },
        { kind: 'storyboard', name: '分镜表 Markdown', available: shots > 0 },
        { kind: 'manifest', name: '项目清单 JSON', available: true },
        { kind: 'covers', name: '封面静帧', available: !!cover, objectKey: cover?.objectKey ?? null },
      ],
    };
  }

  /** 按类型生成导出内容，由控制器写入响应流。 */
  async build(workspaceId: string, projectId: string, kind: string): Promise<ExportContent> {
    if (!(EXPORT_KINDS as readonly string[]).includes(kind)) {
      throw new AppError(
        ErrorCode.INVALID_INPUT,
        `不支持的导出类型 ${kind || '(空)'}，可选：${EXPORT_KINDS.join('、')}`,
        400,
      );
    }
    const project = await this.ownProject(workspaceId, projectId);
    const fileName = safeFileName(project.title);
    switch (kind as ExportKind) {
      case 'srt':
        return this.buildSrt(project, fileName);
      case 'script':
        return this.buildScript(project, fileName);
      case 'storyboard':
        return this.buildStoryboard(project, fileName);
      case 'manifest':
        return this.buildManifest(workspaceId, project, fileName);
      case 'covers':
        return this.buildCovers(workspaceId, project, fileName);
    }
  }

  private async buildSrt(project: Project, name: string): Promise<ExportContent> {
    const [shots, audio] = await Promise.all([
      this.prisma.shot.findMany({ where: { projectId: project.id }, orderBy: { ordinal: 'asc' } }),
      this.prisma.audioTrack.findFirst({
        where: { projectId: project.id },
        orderBy: { version: 'desc' },
      }),
    ]);
    if (shots.length === 0) {
      throw new AppError(ErrorCode.INVALID_STATE, '尚无分镜，无法导出字幕', 409);
    }
    const timeline = Array.isArray(audio?.timeline)
      ? (audio!.timeline as Array<Record<string, unknown>>)
      : [];

    const blocks = shots.map((shot, index) => {
      const slot = timeline[index] ?? {};
      let start = shot.startMs;
      let end = shot.endMs;
      if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
        start = Number(slot.startMs ?? index * 3000);
        end = Number(slot.endMs ?? start + 3000);
        if (!Number.isFinite(end) || end <= start) end = start + 3000;
      }
      const text = asString(shot.scriptText) ?? asString(slot.text) ?? '';
      return `${index + 1}\n${formatSrtTime(start)} --> ${formatSrtTime(end)}\n${text}\n`;
    });
    return {
      contentType: 'text/plain; charset=utf-8',
      fileName: `${name}.srt`,
      body: blocks.join('\n'),
    };
  }

  private async buildScript(project: Project, name: string): Promise<ExportContent> {
    const script = project.currentScriptId
      ? await this.prisma.scriptDraft.findUnique({ where: { id: project.currentScriptId } })
      : await this.prisma.scriptDraft.findFirst({
          where: { projectId: project.id },
          orderBy: { version: 'desc' },
        });
    if (!script) {
      throw new AppError(ErrorCode.INVALID_STATE, '尚无口播稿，无法导出', 409);
    }

    const content = asRecord(script.content) ?? {};
    const paragraphs: Paragraph[] = [];
    const appendValue = (kind: string, value: unknown): void => {
      if (typeof value === 'string') {
        const text = asString(value);
        if (text) paragraphs.push({ kind, text });
        return;
      }
      if (Array.isArray(value)) {
        for (const item of value) {
          const record = asRecord(item);
          const text = asString(record?.text ?? item);
          if (!text) continue;
          paragraphs.push({
            kind: asString(record?.kind) ?? kind,
            text,
            sourceReference: asString(record?.sourceReference) ?? undefined,
          });
        }
      }
    };

    // 当前数据结构：content.paragraphs（含 kind 字段）；同时兼容按段落类型分组的历史结构。
    if (Array.isArray(content.paragraphs)) {
      appendValue('body', content.paragraphs);
    }
    for (const kind of ['opening', 'body', 'turn', 'ending']) {
      if (content[kind] !== undefined) appendValue(kind, content[kind]);
    }

    const labels: Record<string, string> = {
      opening: '开头',
      body: '正文',
      turn: '转折',
      ending: '结尾',
    };
    const lines = [
      `# ${project.title}`,
      '',
      `> 口播稿 · ${script.mode === 'ORIGINAL' ? '原文模式' : 'AI 改编'} · 第 ${script.version} 版`,
      '',
    ];
    let lastLabel = '';
    for (const paragraph of paragraphs) {
      const label = labels[paragraph.kind] ?? '正文';
      if (label !== lastLabel) {
        lines.push(`## ${label}`, '');
        lastLabel = label;
      }
      lines.push(paragraph.text, '');
      if (paragraph.sourceReference) {
        lines.push(`> 原文依据：${paragraph.sourceReference}`, '');
      }
    }
    return {
      contentType: 'text/markdown; charset=utf-8',
      fileName: `${name}-口播稿.md`,
      body: lines.join('\n'),
    };
  }

  private async buildStoryboard(project: Project, name: string): Promise<ExportContent> {
    const shots = await this.prisma.shot.findMany({
      where: { projectId: project.id },
      orderBy: { ordinal: 'asc' },
      include: { candidates: { orderBy: { createdAt: 'asc' } } },
    });
    if (shots.length === 0) {
      throw new AppError(ErrorCode.INVALID_STATE, '尚无分镜，无法导出分镜表', 409);
    }

    const lines = [
      `# ${project.title} · 分镜表`,
      '',
      '| 镜头号 | 时间 | 口播 | 原文依据 | 画面主体 | 动作 | 方式 | 状态 |',
      '| --- | --- | --- | --- | --- | --- | --- | --- |',
    ];
    for (const shot of shots) {
      const spec = asRecord(shot.spec) ?? {};
      const methods = shot.candidates.length
        ? shot.candidates.map((candidate) => `${candidate.source}(${candidate.status})`).join('、')
        : '待定';
      const status = shot.confirmed
        ? '已确认'
        : shot.candidates.some(
              (candidate) => candidate.status === 'APPROVED' || candidate.status === 'SELECTED',
            )
          ? '已选素材'
          : '待确认';
      lines.push(
        `| ${shot.ordinal} | ${formatSrtTime(shot.startMs)} - ${formatSrtTime(shot.endMs)} ` +
          `| ${escapeCell(shot.scriptText || '')} ` +
          `| ${escapeCell(asString(spec.sourceReference) ?? shot.sourceReference ?? '')} ` +
          `| ${escapeCell(asString(spec.subject) ?? '')} ` +
          `| ${escapeCell(asString(spec.action) ?? '')} ` +
          `| ${escapeCell(methods)} | ${status} |`,
      );
    }
    lines.push('', '> 状态说明：已确认 = 用户已确认镜头；已选素材 = 已有候选素材；待确认 = 尚未选定。');
    return {
      contentType: 'text/markdown; charset=utf-8',
      fileName: `${name}-分镜表.md`,
      body: lines.join('\n'),
    };
  }

  private async buildManifest(
    workspaceId: string,
    project: Project,
    name: string,
  ): Promise<ExportContent> {
    const [shots, scripts, audios, article, exportsInfo] = await Promise.all([
      this.prisma.shot.findMany({
        where: { projectId: project.id },
        orderBy: { ordinal: 'asc' },
        include: { candidates: { select: { id: true, source: true, status: true } } },
      }),
      this.prisma.scriptDraft.findMany({
        where: { projectId: project.id },
        orderBy: { version: 'desc' },
        select: { id: true, version: true, mode: true, estimatedDurationSec: true },
      }),
      this.prisma.audioTrack.findMany({
        where: { projectId: project.id },
        orderBy: { version: 'desc' },
      }),
      project.articleSourceId
        ? this.prisma.articleSource.findFirst({
            where: { id: project.articleSourceId, workspaceId },
            select: {
              id: true,
              sourceType: true,
              url: true,
              title: true,
              author: true,
              publishedAt: true,
              version: true,
            },
          })
        : Promise.resolve(null),
      this.list(workspaceId, project.id),
    ]);

    const manifest = {
      schemaVersion: 1,
      generatedAt: new Date().toISOString(),
      title: project.title,
      scriptMode: project.scriptMode,
      aspectRatio: project.aspectRatio,
      articleSource: article,
      project: {
        id: project.id,
        stage: project.stage,
        language: project.language,
        createdAt: project.createdAt,
        updatedAt: project.updatedAt,
      },
      scripts,
      audios: audios.map((audio) => ({
        id: audio.id,
        version: audio.version,
        objectKey: audio.objectKey,
        durationMs: audio.durationMs,
        status: audio.status,
        timelineEntries: Array.isArray(audio.timeline) ? audio.timeline.length : 0,
      })),
      shots: shots.map((shot) => ({
        ordinal: shot.ordinal,
        scriptText: shot.scriptText,
        startMs: shot.startMs,
        endMs: shot.endMs,
        targetDurationMs: shot.targetDurationMs,
        sourceReference: shot.sourceReference,
        spec: asRecord(shot.spec),
        confirmed: shot.confirmed,
        candidates: shot.candidates,
      })),
      exports: exportsInfo.items,
      rightsDeclaration:
        '来源与许可声明：所导入的文章、上传的图片与音视频素材以及对其的使用授权，均由用户自行确认并负责；平台仅按用户指令完成生成、编辑与导出，不对素材权属作担保。',
      copyrightNotice:
        '版权风险提示：请在商业发布前核对原文、图片、音乐和视频素材的授权范围；如素材涉及第三方权利，请自行取得授权。因素材侵权产生的责任由使用者承担。',
    };
    return {
      contentType: 'application/json; charset=utf-8',
      fileName: `${name}-项目清单.json`,
      body: JSON.stringify(manifest, null, 2),
    };
  }

  private async buildCovers(
    workspaceId: string,
    project: Project,
    name: string,
  ): Promise<ExportContent> {
    const asset = await this.findProjectImageAsset(workspaceId, project);
    const body = asset
      ? {
          available: true,
          objectKey: asset.objectKey,
          url: await this.storage.createDownloadUrl(asset.objectKey),
          expiresIn: this.config.get<number>('signedUrlTtlSeconds') ?? 900,
        }
      : {
          available: false,
          message: '项目中暂无可用的 PNG 封面静帧，请先上传图片素材或重新渲染生成封面。',
        };
    return {
      contentType: 'application/json; charset=utf-8',
      fileName: `${name}-封面.json`,
      body: JSON.stringify(body, null, 2),
    };
  }

  private async ownProject(workspaceId: string, projectId: string): Promise<Project> {
    const project = await this.prisma.project.findFirst({
      where: { id: projectId, workspaceId, deletedAt: null },
    });
    if (!project) {
      throw new AppError(ErrorCode.NOT_FOUND, '项目不存在', 404);
    }
    return project;
  }

  private async findRenderedVideo(
    workspaceId: string,
    project: Project,
  ): Promise<{ objectKey: string } | null> {
    const or: Prisma.AssetWhereInput[] = [
      { objectKey: { startsWith: `output/${project.id}/` } },
    ];
    if (project.articleSourceId) or.push({ sourceArticleId: project.articleSourceId });
    return this.prisma.asset.findFirst({
      where: {
        workspaceId,
        mimeType: 'video/mp4',
        status: 'READY',
        deletedAt: null,
        OR: or,
      },
      orderBy: { createdAt: 'desc' },
      select: { objectKey: true },
    });
  }

  private async findProjectImageAsset(
    workspaceId: string,
    project: Project,
  ): Promise<{ objectKey: string } | null> {
    const or: Prisma.AssetWhereInput[] = [
      { candidates: { some: { shot: { projectId: project.id } } } },
    ];
    if (project.articleSourceId) or.push({ sourceArticleId: project.articleSourceId });
    return this.prisma.asset.findFirst({
      where: {
        workspaceId,
        mimeType: 'image/png',
        status: 'READY',
        deletedAt: null,
        OR: or,
      },
      orderBy: { createdAt: 'desc' },
      select: { objectKey: true },
    });
  }
}
