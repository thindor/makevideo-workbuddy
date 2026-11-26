import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { AppError, ErrorCode } from '../common/errors';
import { ICON_WHITELIST } from './visual-spec';

export interface VisualQcIssue {
  shotOrdinal: number;
  type: 'anchor' | 'number' | 'icon' | 'diversity' | 'candidate' | 'script';
  message: string;
}

export interface VisualQcReport {
  overall: number;
  fitScore: number;
  diversityScore: number;
  defectScore: number;
  metrics: {
    shotCount: number;
    anchorHit: number;
    numberGrounded: number;
    iconCovered: number;
    maxSkillStreak: number;
    confirmedCount: number;
  };
  issues: VisualQcIssue[];
}

/**
 * 画面质检：从「有没有动作」升级到「画得对不对」。
 * 动作分（帧差/事件间隔）仍由离线抽帧脚本负责；这里在渲染前用画面契约做静态质检，
 * 把「念 A 画 B」「数字没来源」「灰框没图标」「相邻镜头一个样」提前拦下来。
 */
@Injectable()
export class VisualQcService {
  constructor(private readonly prisma: PrismaService) {}

  async check(workspaceId: string, projectId: string): Promise<VisualQcReport> {
    const project = await this.prisma.project.findFirst({
      where: { id: projectId, workspaceId, deletedAt: null },
      select: { id: true },
    });
    if (!project) throw new AppError(ErrorCode.NOT_FOUND, '项目不存在', 404);

    const shots = await this.prisma.shot.findMany({
      where: { projectId },
      orderBy: { ordinal: 'asc' },
      select: {
        id: true,
        ordinal: true,
        scriptText: true,
        confirmed: true,
        spec: true,
        candidates: { where: { status: 'READY' }, select: { id: true } },
      },
    });
    const n = shots.length;
    if (n === 0) {
      return {
        overall: 0, fitScore: 0, diversityScore: 0, defectScore: 0,
        metrics: { shotCount: 0, anchorHit: 0, numberGrounded: 0, iconCovered: 0, maxSkillStreak: 0, confirmedCount: 0 },
        issues: [{ shotOrdinal: 0, type: 'script', message: '尚未生成分镜' }],
      };
    }

    const issues: VisualQcIssue[] = [];
    let anchorHit = 0;
    let numberGrounded = 0;
    let iconCovered = 0;
    let scriptCovered = 0;
    let maxSkillStreak = 0;
    let streak = 0;
    let previousSkill = '';

    for (const shot of shots) {
      const spec = (shot.spec ?? {}) as Record<string, unknown>;
      const vs = (spec.visualSpec ?? {}) as Record<string, unknown>;

      const anchor = String(vs.anchor ?? '');
      const anchorOk = typeof spec.anchorOk === 'boolean'
        ? spec.anchorOk
        : Boolean(anchor && shot.scriptText.includes(anchor));
      if (anchorOk) anchorHit += 1;
      else issues.push({
        shotOrdinal: shot.ordinal,
        type: 'anchor',
        message: anchor ? `锚点「${anchor}」没出现在这句口播里` : '缺少画面锚点',
      });

      const numberOk = spec.numberGrounding !== false;
      if (numberOk) numberGrounded += 1;
      else issues.push({ shotOrdinal: shot.ordinal, type: 'number', message: '画面参数里有台词中不存在的数字' });

      const icon = String(vs.icon ?? '');
      if (ICON_WHITELIST.includes(icon)) iconCovered += 1;
      else issues.push({ shotOrdinal: shot.ordinal, type: 'icon', message: '缺合适的语义图标，画面可能出现空灰框' });

      if (shot.scriptText.trim()) scriptCovered += 1;
      if (shot.candidates.length === 0) {
        issues.push({ shotOrdinal: shot.ordinal, type: 'candidate', message: '该镜还没有可用画面候选' });
      }

      const skillCode = String(spec.skillCode ?? '');
      streak = skillCode && skillCode === previousSkill ? streak + 1 : 1;
      previousSkill = skillCode;
      maxSkillStreak = Math.max(maxSkillStreak, streak);
    }
    if (maxSkillStreak > 2) {
      issues.push({
        shotOrdinal: 0,
        type: 'diversity',
        message: `有 ${maxSkillStreak} 个相邻镜头用了同一个 Skill，画面会显得重复`,
      });
    }

    const pct = (value: number) => Math.round((value / n) * 100);
    const anchorScore = pct(anchorHit);
    const groundingScore = pct(numberGrounded);
    const iconScore = pct(iconCovered);
    const subtitleScore = pct(scriptCovered);
    const fitScore = Math.round(anchorScore * 0.4 + groundingScore * 0.3 + iconScore * 0.2 + subtitleScore * 0.1);
    const diversityScore = Math.max(0, 100 - Math.max(0, maxSkillStreak - 2) * 20);
    const confirmed = shots.filter((s) => s.confirmed).length;
    const defectScore = Math.max(0, 100 - Math.round((issues.length / n) * 18) - (confirmed < n ? Math.round(((n - confirmed) / n) * 20) : 0));
    const overall = Math.round(fitScore * 0.6 + diversityScore * 0.2 + defectScore * 0.2);

    return {
      overall,
      fitScore,
      diversityScore,
      defectScore,
      metrics: { shotCount: n, anchorHit, numberGrounded, iconCovered, maxSkillStreak, confirmedCount: confirmed },
      issues: issues.slice(0, 30),
    };
  }

  /**
   * 数据飞轮：记录「系统原计划 vs 用户最终选择」。
   * 积累下来的 override 样本以后可直接做 few-shot prompt 优化。
   */
  async recordFeedback(input: {
    workspaceId: string;
    projectId: string;
    shotId: string;
    field: string;
    original: unknown;
    updated: unknown;
  }) {
    const key = 'feedback.visual-overrides';
    const setting = await this.prisma.configSetting.findUnique({ where: { key } });
    const list = Array.isArray(setting?.value) ? (setting!.value as Array<Record<string, unknown>>) : [];
    list.push({
      workspaceId: input.workspaceId,
      projectId: input.projectId,
      shotId: input.shotId,
      field: input.field,
      original: input.original,
      updated: input.updated,
      at: new Date().toISOString(),
    });
    // 只保留最近 300 条，避免配置表单无限膨胀
    const trimmed = list.slice(-300);
    await this.prisma.configSetting.upsert({
      where: { key },
      create: { key, category: 'feedback', value: trimmed as never },
      update: { value: trimmed as never },
    });
    return { recorded: true, samples: trimmed.length };
  }
}
