import {
  BadRequestException,
  Body,
  Controller,
  Get,
  NotFoundException,
  Param,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { basename, resolve, sep } from 'node:path';
import { IsArray, IsIn, IsObject, IsOptional, IsString, MaxLength, ValidateNested } from 'class-validator';
import { Type } from 'class-transformer';
import { RequestWithUser, SessionGuard } from '../auth/guards';
import { SkillRunnerService, RunSkillResult } from './skill-runner.service';
import { AgentPlannerService, AgentRunResult } from './agent-planner.service';
import { AgentVisualService, GenerateVisualInput, GenerateVisualResult } from './agent-visual.service';
import { ProjectsService } from '../projects/projects.service';
import { SkillPlan } from '@app/contracts';
import { auditSkillNumbers, diversifyPlans, groundVisualSpec } from './visual-spec';
import { VisualQcService } from './visual-qc.service';
import { ConfigService } from '@nestjs/config';

class RunSkillDto {
  @IsString()
  skillCode!: string;

  @IsObject()
  inputs!: Record<string, unknown>;

  @IsOptional()
  @IsObject()
  render?: { durationSec?: number; fps?: number; width?: number; height?: number };
}

class AgentRunDto {
  @IsString()
  @MaxLength(200)
  title!: string;

  @IsString()
  @MaxLength(20000)
  content!: string;

  @IsOptional()
  @IsString()
  projectId?: string;

  @IsOptional()
  @IsObject()
  render?: { durationSec?: number; fps?: number; width?: number; height?: number };
}

class PlanDto {
  @IsString()
  @MaxLength(200)
  title!: string;

  @IsString()
  @MaxLength(20000)
  content!: string;

  @IsOptional()
  @IsString()
  projectId?: string;
}

class PlanBatchDto {
  @IsString()
  @MaxLength(200)
  title!: string;

  @IsOptional()
  @IsString()
  projectId?: string;

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => PlanItemDto)
  items!: PlanItemDto[];
}

class PlanItemDto {
  @IsString()
  id!: string;

  @IsString()
  @MaxLength(20000)
  content!: string;
}

class VisualDto {
  @IsString()
  projectId!: string;

  @IsString()
  shotId!: string;

  @IsOptional()
  @IsObject()
  inputsOverride?: Record<string, unknown>;

  @IsOptional()
  @IsIn(['draft', 'final'])
  quality?: 'draft' | 'final';
}

/**
 * Skill 目录、试运行与 Agent 端点。
 * - GET  /skills                    列出可用 skill
 * - POST /skills/run                手动指定 skill + 参数跑一次（草稿/高清都走这里）
 * - POST /skills/agent:plan         只规划：文章 → agent 选 skill + 填参数（不渲染，秒级返回）
 * - POST /skills/agent:run          规划 + 执行一条龙
 * - GET  /skills/artifacts/:file    取回隔离区成片（仅本人的产物，支持 Range 拖动）
 */
@Controller('skills')
@UseGuards(SessionGuard)
export class SkillsController {
  constructor(
    private readonly runner: SkillRunnerService,
    private readonly agent: AgentPlannerService,
    private readonly visual: AgentVisualService,
    private readonly config: ConfigService,
    private readonly projects: ProjectsService,
    private readonly qc: VisualQcService,
  ) {}

  @Get()
  list() {
    return { items: this.runner.listSkills() };
  }

  /** 渲染前画面质检：贴合分 / 多样性分 / 缺陷分。 */
  @Get('visual-qc')
  visualQc(@Req() req: RequestWithUser, @Query('projectId') projectId: string) {
    return this.qc.check(req.user!.workspaceId, String(projectId ?? ''));
  }

  /** 用户改动画面方案时记录原计划，供后续 prompt 优化使用。 */
  @Post('visual-feedback')
  visualFeedback(@Req() req: RequestWithUser, @Body() dto: {
    projectId: string; shotId: string; field: string; original: unknown; updated: unknown;
  }) {
    return this.qc.recordFeedback({
      workspaceId: req.user!.workspaceId,
      projectId: String(dto.projectId ?? ''),
      shotId: String(dto.shotId ?? ''),
      field: String(dto.field ?? ''),
      original: dto.original,
      updated: dto.updated,
    });
  }

  /** 只规划不渲染：前端拿到结果让用户看/改，再决定要不要出片。 */
  @Post('agent:plan')
  async plan(@Body() dto: PlanDto): Promise<SkillPlan> {
    return this.agent.plan({ title: dto.title, content: dto.content, projectId: dto.projectId });
  }

  /**
   * 批量规划：一次请求并发规划多个镜头，服务端内部调模型。
   * 用单次 HTTP 请求，避免前端同时发十几个 POST 占满浏览器连接池，
   * 把后续保存等操作全部堵死（实测 6 连接上限导致保存请求永远挂起）。
   */
  @Post('plan-batch')
  async planBatch(
    @Req() req: Request & { user?: { workspaceId?: string }; body?: Record<string, unknown> },
  ): Promise<{ plans: Array<{
    id: string; skillCode: string; reason: string; inputs?: Record<string, unknown>;
    visualSpec?: Record<string, unknown>; anchorOk?: boolean; numberGrounding?: boolean; adjusted?: boolean;
  }> }> {
    // 直接从请求体读取，跳过 DTO 转换：Nest 的 global ValidationPipe 会把此类
    // 带嵌套数组的 DTO 误按 PlanDto 校验（实测 projectId/items 被判为多余字段）。
    const body = (req.body ?? {}) as {
      title?: string;
      projectId?: string;
      items?: Array<{ id: string; content: string }>;
    };
    const title = String(body.title ?? '').slice(0, 200);
    const items = Array.isArray(body.items) ? body.items.slice(0, 50) : [];
    const contents = items.map((item) => String(item.content ?? '').slice(0, 20000));

    const raw = await Promise.all(items.map(async (item, index) => {
      const content = contents[index];
      try {
        const plan = await this.agent.plan({ title, content, projectId: body.projectId });
        // 画面契约接地：anchor 必须是口播原词，数字必须来自台词，图标必须合规。
        const grounded = groundVisualSpec(plan.visualSpec, content);
        const numberAudit = auditSkillNumbers(plan.inputs, content);
        const reason = numberAudit.grounded
          ? plan.reason
          : `${plan.reason}（参数数字 ${numberAudit.ungrounded.join('、')} 未在口播中出现，已标记待核对）`;
        return {
          id: item.id,
          skillCode: plan.skillCode,
          reason,
          inputs: plan.inputs,
          confidence: plan.confidence,
          visualSpec: grounded.spec as Record<string, unknown>,
          anchorOk: grounded.anchorOk,
          numberGrounding: numberAudit.grounded,
        };
      } catch {
        return {
          id: item.id,
          skillCode: 'layout.subtitle_card',
          reason: '自动规划失败，先用逐句字幕兜底',
          inputs: {} as Record<string, unknown>,
          confidence: 0.3,
          visualSpec: groundVisualSpec({}, content).spec as Record<string, unknown>,
          anchorOk: false,
          numberGrounding: true,
        };
      }
    }));

    // 相邻镜头不许连续用同一个 Skill/同一组参数，避免整片画面看起来一模一样。
    const results = diversifyPlans(raw, contents);

    // 服务端直接落库（skillCode + 参数 + 画面契约），前端一次请求搞定规划+持久化，
    // 渲染时直接读 spec.skillInputs，保证"预览用什么参数、成片就用什么参数"。
    if (body.projectId && req.user?.workspaceId) {
      await Promise.all(results.filter((r) => r.skillCode).map((r) =>
        this.projects.setShotSkill(req.user!.workspaceId!, body.projectId!, r.id, r.skillCode, {
          inputs: r.inputs,
          reason: r.reason,
          confidence: r.confidence,
          visualSpec: r.visualSpec,
          anchorOk: r.anchorOk,
          numberGrounding: r.numberGrounding,
          diversityAdjusted: r.adjusted,
        }).catch(() => undefined),
      ));
    }
    return { plans: results };
  }

  @Post('run')
  async run(@Req() req: RequestWithUser, @Body() dto: RunSkillDto): Promise<RunSkillResult> {
    return this.runner.run({
      skillCode: dto.skillCode,
      inputs: dto.inputs,
      render: dto.render,
      workspaceId: req.user!.workspaceId,
    });
  }

  /**
   * 嵌入制作流程：给某一镜生成 Agent 画面。
   * 读该镜文案 → 选 skill + 填参数 → 渲染 → 上传 OSS → 建成 SKILL 候选，
   * 之后全片合成会自动把这段画面作为该镜底图。
   */
  @Post('shot-visual')
  async shotVisual(
    @Req() req: RequestWithUser,
    @Body() dto: VisualDto,
  ): Promise<GenerateVisualResult> {
    const input: GenerateVisualInput = {
      workspaceId: req.user!.workspaceId,
      projectId: dto.projectId,
      shotId: dto.shotId,
      inputsOverride: dto.inputsOverride,
      quality: dto.quality ?? 'draft',
    };
    return this.visual.generate(input);
  }

  /** Agent 自动链路：文章 → 规划 → 执行。 */
  @Post('agent:run')
  async agentRun(@Req() req: RequestWithUser, @Body() dto: AgentRunDto): Promise<AgentRunResult> {
    return this.agent.run({
      title: dto.title,
      content: dto.content,
      render: dto.render,
      workspaceId: req.user!.workspaceId,
      projectId: dto.projectId,
    });
  }

  /**
   * 取回隔离区成片。安全要点：
   * - 文件名必须是纯 basename（防 ../ 穿越）
   * - 产物目录强制拼 workspaceId，只能取自己 workspace 的产物
   */
  @Get('artifacts/:file')
  async artifact(
    @Req() req: RequestWithUser,
    @Param('file') file: string,
    @Res() res: Response,
  ): Promise<void> {
    if (!file || file !== basename(file) || !/^skill-[\w-]+\.mp4$/.test(file)) {
      throw new BadRequestException('非法的产物文件名');
    }
    const configured = this.config.get<string>('skillQuarantineRoot');
    const root = configured?.trim()
      ? resolve(configured)
      : resolve(process.cwd(), '../../output/skill-quarantine');
    const workspaceId = req.user!.workspaceId;
    const fullPath = resolve(root, workspaceId, file);

    // 二次确认没有跳出 workspace 目录
    if (!fullPath.startsWith(resolve(root, workspaceId) + sep)) {
      throw new BadRequestException('非法的产物路径');
    }
    let size: number;
    try {
      const info = await stat(fullPath);
      size = info.size;
    } catch {
      throw new NotFoundException('产物不存在或已被清理');
    }

    res.setHeader('Content-Type', 'video/mp4');
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Cache-Control', 'private, max-age=3600');

    // 支持 Range，让 <video> 能拖动进度条
    const range = (req.headers as Request['headers'] & { range?: string }).range;
    if (range) {
      const match = range.match(/bytes=(\d*)-(\d*)/);
      if (!match) {
        res.status(416).end();
        return;
      }
      const start = match[1] ? parseInt(match[1], 10) : 0;
      const end = match[2] ? parseInt(match[2], 10) : size - 1;
      if (start >= size || end >= size || start > end) {
        res.status(416).setHeader('Content-Range', `bytes */${size}`).end();
        return;
      }
      res.status(206);
      res.setHeader('Content-Range', `bytes ${start}-${end}/${size}`);
      res.setHeader('Content-Length', String(end - start + 1));
      createReadStream(fullPath, { start, end }).pipe(res);
      return;
    }

    res.setHeader('Content-Length', String(size));
    createReadStream(fullPath).pipe(res);
  }
}
