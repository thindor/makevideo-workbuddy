import { Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { SkillPlan } from '@app/contracts';
import { PrismaService } from '../prisma/prisma.service';
import { StorageProvider } from '../providers/storage.provider';
import { AgentPlannerService } from './agent-planner.service';
import { SkillRunnerService, RunSkillResult } from './skill-runner.service';
import { AppError, ErrorCode } from '../common/errors';
import { auditSkillNumbers, groundVisualSpec } from './visual-spec';

export interface GenerateVisualInput {
  workspaceId: string;
  projectId: string;
  shotId: string;
  /** 用户手动改过的参数；不传就用 agent 的规划 */
  inputsOverride?: Record<string, unknown>;
  /** 画质：draft 低清快预览 / final 高清 */
  quality?: 'draft' | 'final';
}

export interface GenerateVisualResult {
  ok: boolean;
  plan?: SkillPlan;
  execution?: RunSkillResult;
  assetId?: string;
  candidateId?: string;
  previewUrl?: string;
  error?: string;
}

/**
 * 把 Agent 接进现有制作流程的分镜环节。
 * 流程：读这一镜的文案 → agent 选 skill+填参数 → 小黑屋渲染 → 上传 OSS 成 Asset →
 *       建一个 SKILL 候选指向该 Asset。渲染全片时 handleRender 会把 Asset 当底图，画面就进成片了。
 */
@Injectable()
export class AgentVisualService {
  private readonly logger = new Logger(AgentVisualService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageProvider,
    private readonly planner: AgentPlannerService,
    private readonly runner: SkillRunnerService,
  ) {}

  async generate(input: GenerateVisualInput): Promise<GenerateVisualResult> {
    try {
      const shot = await this.prisma.shot.findFirst({
        where: { id: input.shotId, projectId: input.projectId },
      });
      if (!shot) throw new AppError(ErrorCode.NOT_FOUND, '镜头不存在', 404);

      const project = await this.prisma.project.findFirst({
        where: { id: input.projectId, workspaceId: input.workspaceId },
      });
      if (!project) throw new AppError(ErrorCode.NOT_FOUND, '项目不存在', 404);

      const spec = (shot.spec ?? {}) as Record<string, unknown>;
      const visualSpec = (spec.visualSpec ?? {}) as Record<string, unknown>;
      // 把这一镜的信息当作给 agent 的「文章」——它据此判断该画什么图、填什么数据。
      // 画面契约里的 anchor 会明确告诉模型：念到这个词时对应元素才出场。
      const articleTitle = String(visualSpec.subject ?? spec.subject ?? '画面要点');
      const articleContent = [
        `口播原文：${String(shot.scriptText ?? '')}`,
        visualSpec.action ? `画面动作：${String(visualSpec.action)}` : spec.action ? `画面动作：${String(spec.action)}` : '',
        visualSpec.anchor ? `锚点（念到这个词时画面元素出场，必须用原词）：${String(visualSpec.anchor)}` : '',
        visualSpec.data ? `台词里的数据：${String(visualSpec.data)}` : '',
        visualSpec.emphasis ? `最该强调：${String(visualSpec.emphasis)}` : '',
        spec.onScreenText ? `屏幕文字：${String(spec.onScreenText)}` : '',
      ].filter(Boolean).join('\n');

      // 1. 规划。🔴 已确认过的 Skill/参数必须原样使用：
      // 之前每次点「生成画面」都重新问模型，结果预览画面和下拉框里选的 Skill 不是一回事。
      let plan: SkillPlan;
      if (input.inputsOverride) {
        plan = {
          skillCode: String(spec.skillCode ?? 'data_chart.bar_chart'),
          reason: '用户手动调整参数后重新生成',
          inputs: input.inputsOverride,
          confidence: 1,
          visualSpec: (visualSpec ?? {}) as never,
        };
      } else if (spec.skillCode && spec.skillInputs) {
        plan = {
          skillCode: String(spec.skillCode),
          reason: String(spec.skillReason ?? ''),
          inputs: spec.skillInputs as Record<string, unknown>,
          confidence: Number(spec.skillConfidence ?? 1),
          visualSpec: (visualSpec ?? {}) as never,
        };
      } else {
        plan = await this.planner.plan({ title: articleTitle, content: articleContent, projectId: input.projectId });
        // 首次规划也要接地，并把契约写回镜头，保证后续预览/成片用同一份画面脚本。
        const grounded = groundVisualSpec(plan.visualSpec, String(shot.scriptText ?? ''));
        plan = { ...plan, visualSpec: grounded.spec as never };
        await this.prisma.shot.update({
          where: { id: shot.id },
          data: {
            spec: {
              ...spec,
              visualSpec: grounded.spec,
              anchorOk: grounded.anchorOk,
              numberGrounding: auditSkillNumbers(plan.inputs, String(shot.scriptText ?? '')).grounded,
            } as never,
          },
        });
      }
      this.logger.log(`第 ${shot.ordinal} 镜 agent 画面：${plan.skillCode}`);

      // 2. 小黑屋渲染
      const isFinal = input.quality === 'final';
      const execution = await this.runner.run({
        skillCode: plan.skillCode,
        inputs: plan.inputs,
        workspaceId: input.workspaceId,
        render: isFinal
          ? { durationSec: 6, fps: 30, width: 1080, height: 1920 }
          : { durationSec: 4, fps: 15, width: 540, height: 960 },
      });
      if (!execution.ok || !execution.outputPath) {
        return { ok: false, plan, execution, error: execution.error ?? '渲染失败' };
      }

      // 3. 上传 OSS → 建 Asset（这样渲染全片时会被当底图消费）
      const bytes = await readFile(execution.outputPath);
      const objectKey = `assets/${input.workspaceId}/agent-visual-${randomUUID()}.mp4`;
      await this.storage.putObject(objectKey, bytes, 'video/mp4');

      let meta: { durationMs?: number } = {};
      if (execution.report?.duration) {
        meta = { durationMs: Math.round(Number(execution.report.duration) * 1000) };
      }
      const asset = await this.prisma.asset.create({
        data: {
          workspaceId: input.workspaceId,
          objectKey,
          name: `Agent 画面 · 第${shot.ordinal}镜`,
          mimeType: 'video/mp4',
          sizeBytes: bytes.length,
          status: 'READY',
          licenseDeclared: true,
          mediaMeta: meta as never,
          tags: ['agent生成', plan.skillCode] as never,
        },
      });

      // 4. 旧候选置 REPLACED，新建 SKILL 候选指向这个 Asset
      await this.prisma.shotCandidate.updateMany({
        where: { shotId: shot.id, status: { in: ['PROPOSED', 'READY'] } },
        data: { status: 'REPLACED' },
      });
      const candidate = await this.prisma.shotCandidate.create({
        data: {
          shotId: shot.id,
          source: 'SKILL',
          assetId: asset.id,
          prompt: {
            skillCode: plan.skillCode,
            reason: plan.reason,
            inputs: plan.inputs,
            visualSpec: plan.visualSpec,
            quality: isFinal ? 'final' : 'draft',
          } as never,
          status: 'READY',
        },
      });
      await this.prisma.shot.update({ where: { id: shot.id }, data: { confirmed: false } });

      const previewUrl = await this.storage.createDownloadUrl(objectKey);
      return {
        ok: true,
        plan,
        execution,
        assetId: asset.id,
        candidateId: candidate.id,
        previewUrl,
      };
    } catch (e) {
      this.logger.error(`agent 画面生成失败：${(e as Error).message}`);
      return { ok: false, error: (e as Error).message };
    }
  }
}
