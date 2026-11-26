import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { join } from 'node:path';
import { PrismaModule } from '../prisma/prisma.module';
import { CreditsModule } from '../credits/credits.module';
import { ProvidersModule } from '../providers/providers.module';
import { CommerceModule } from '../commerce/commerce.module';
import { SkillRunnerService } from '../skills/skill-runner.service';
import { NarrativeService } from '../skills/narrative.service';
import { TaskProcessor } from './task.processor';
import { WorkerRunner } from './worker.runner';
import configuration from '../config/configuration';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      load: [configuration],
      envFilePath: [join(process.cwd(), '../../.env'), join(process.cwd(), '.env')],
    }),
    PrismaModule,
    CreditsModule,
    ProvidersModule,
    CommerceModule,
  ],
  providers: [SkillRunnerService, NarrativeService, TaskProcessor, WorkerRunner],
})
export class WorkerModule {}
