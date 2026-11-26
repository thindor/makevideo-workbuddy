import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { PrismaModule } from '../prisma/prisma.module';
import { ProvidersModule } from '../providers/providers.module';
import { ProjectsModule } from '../projects/projects.module';
import { SkillRunnerService } from './skill-runner.service';
import { AgentPlannerService } from './agent-planner.service';
import { AgentVisualService } from './agent-visual.service';
import { SkillsController } from './skills.controller';
import { VisualQcService } from './visual-qc.service';

@Module({
  imports: [AuthModule, PrismaModule, ProvidersModule, ProjectsModule],
  controllers: [SkillsController],
  providers: [SkillRunnerService, AgentPlannerService, AgentVisualService, VisualQcService],
  exports: [SkillRunnerService, AgentPlannerService, AgentVisualService, VisualQcService],
})
export class SkillsModule {}
