import { Module } from '@nestjs/common';
import { AuthService } from './auth.service';
import { AuthController } from './auth.controller';
import { RolesGuard, SessionGuard } from './guards';
import { AuditService } from '../common/audit.service';

@Module({
  controllers: [AuthController],
  providers: [AuthService, AuditService, SessionGuard, RolesGuard],
  exports: [AuthService, AuditService, SessionGuard, RolesGuard],
})
export class AuthModule {}
