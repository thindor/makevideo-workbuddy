import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { join } from 'node:path';
import { PrismaModule } from './prisma/prisma.module';
import { QueueModule } from './queue/queue.module';
import { ProvidersModule } from './providers/providers.module';
import { CreditsModule } from './credits/credits.module';
import { ProjectsModule } from './projects/projects.module';
import { AuthModule } from './auth/auth.module';
import { CommerceModule } from './commerce/commerce.module';
import { AdminModule } from './admin/admin.module';
import { AssetsModule } from './assets/assets.module';
import { CmsModule } from './cms/cms.module';
import { ExportsModule } from './exports/exports.module';
import { IngestModule } from './ingest/ingest.module';
import { SkillsModule } from './skills/skills.module';
import { CatalogController } from './catalog.controller';
import { CreditsController } from './credits.controller';
import { HealthController } from './health/health.controller';
import configuration from './config/configuration';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      load: [configuration],
      envFilePath: [join(process.cwd(), '../../.env'), join(process.cwd(), '.env')],
    }),
    PrismaModule,
    QueueModule,
    ProvidersModule,
    AuthModule,
    CreditsModule,
    CommerceModule,
    AdminModule,
    AssetsModule,
    CmsModule,
    ExportsModule,
    IngestModule,
    SkillsModule,
    ProjectsModule,
  ],
  controllers: [
    CatalogController,
    CreditsController,
    HealthController,
  ],
})
export class AppModule {}
