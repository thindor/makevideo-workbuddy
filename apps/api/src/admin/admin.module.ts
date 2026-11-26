import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { CreditsModule } from '../credits/credits.module';
import { SkillsModule } from '../skills/skills.module';
import { ProvidersModule } from '../providers/providers.module';
import { AdminController } from './admin.controller';
import { AdminService } from './admin.service';

// AuthModule 已导出 SessionGuard / RolesGuard / AuditService，
// CreditsModule 导出 CreditsService，PrismaModule 为全局模块。
@Module({
  imports: [AuthModule, CreditsModule, SkillsModule, ProvidersModule],
  providers: [AdminService],
  controllers: [AdminController],
  exports: [AdminService],
})
export class AdminModule {}
