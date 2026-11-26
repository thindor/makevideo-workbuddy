import { Injectable, Logger } from '@nestjs/common';
import { SkillPlan } from '@app/contracts';
import { TextProvider } from '../providers/text.provider';
import { SkillRunnerService, RunSkillResult } from './skill-runner.service';

export interface AgentRunInput {
  title: string;
  content: string;
  workspaceId: string;
  projectId?: string;
  render?: { durationSec?: number; fps?: number; width?: number; height?: number };
}

export interface AgentRunResult {
  ok: boolean;
  plan?: SkillPlan;
  execution?: RunSkillResult;
  error?: string;
}

/**
 * 最小 Agent：读文章 → 规划用哪个 skill 及参数 → 交给 Runner 执行。
 * 这是「每个项目一个 agent」的第一版内核：规划和执行分离，边界清晰。
 * 后续接队列时，本服务的 run() 就是 AGENT_RUN 任务的执行体。
 */
@Injectable()
export class AgentPlannerService {
  private readonly logger = new Logger(AgentPlannerService.name);

  constructor(
    private readonly text: TextProvider,
    private readonly runner: SkillRunnerService,
  ) {}

  /** 只规划不执行：让用户先看 agent 选了什么、填了什么，改完再渲染。 */
  async plan(input: { title: string; content: string; projectId?: string }): Promise<SkillPlan> {
    const skills = this.runner.listSkills().map((s) => ({
      code: s.code,
      inputs: s.inputs,
      inputDocs: s.inputDocs,
    }));
    if (!skills.length) throw new Error('没有可用的 skill');

    const plan = await this.text.planSkill({
      title: input.title,
      content: input.content,
      skills,
    }, { projectId: input.projectId });
    this.logger.log(`agent 规划：选 ${plan.skillCode}（置信度 ${plan.confidence}）· ${plan.reason}`);
    return plan;
  }

  async run(input: AgentRunInput): Promise<AgentRunResult> {
    try {
      // 1. 规划
      const plan = await this.plan(input);
      // 2. 执行：把规划交给小黑屋
      const execution = await this.runner.run({
        skillCode: plan.skillCode,
        inputs: plan.inputs,
        render: input.render,
        workspaceId: input.workspaceId,
      });

      return { ok: execution.ok, plan, execution };
    } catch (e) {
      this.logger.error(`agent 运行失败：${(e as Error).message}`);
      return { ok: false, error: (e as Error).message };
    }
  }
}
