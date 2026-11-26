import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CreditBatchType, LedgerEntryType, Role, User } from '@prisma/client';
import { hash, verify } from '@node-rs/argon2';
import { createHash, randomBytes } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service';
import { AppError, ErrorCode } from '../common/errors';
import { AuditService } from '../common/audit.service';
import { trialCredits } from '../config/defaults';

export interface AuthUser {
  id: string;
  email: string;
  role: Role;
  workspaceId: string;
}

interface LoginAttempt {
  count: number;
  lockedUntil: number;
}

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);
  private readonly attempts = new Map<string, LoginAttempt>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly audit: AuditService,
  ) {}

  private hashToken(token: string): string {
    const secret = this.config.get<string>('sessionSecret') ?? '';
    return createHash('sha256').update(`${secret}:${token}`).digest('hex');
  }

  private async toAuthUser(user: User): Promise<AuthUser> {
    const workspace = await this.prisma.workspace.findUnique({ where: { ownerId: user.id } });
    if (!workspace) {
      throw new AppError(ErrorCode.INVALID_STATE, 'Workspace not found', 500);
    }
    return { id: user.id, email: user.email, role: user.role, workspaceId: workspace.id };
  }

  async register(email: string, password: string): Promise<AuthUser> {
    const normalizedEmail = email.trim().toLowerCase();
    const existing = await this.prisma.user.findUnique({ where: { email: normalizedEmail } });
    if (existing) {
      throw new AppError(ErrorCode.CONFLICT, 'Email already registered', 409);
    }

    const passwordHash = await hash(password);
    const expiresAt = new Date(Date.now() + trialCredits.validDays * 24 * 60 * 60 * 1000);
    // 用户、工作区、试用积分批次与 GRANT 账本在同一事务内创建，保证新用户开箱可用
    const user = await this.prisma.$transaction(async (tx) => {
      const created = await tx.user.create({
        data: {
          email: normalizedEmail,
          passwordHash,
          workspace: { create: { name: `${normalizedEmail.split('@')[0]} 的工作区` } },
        },
        include: { workspace: true },
      });
      const workspaceId = created.workspace!.id;
      const batch = await tx.creditBatch.create({
        data: {
          workspaceId,
          type: CreditBatchType.MANUAL_ADJUSTMENT,
          totalCredits: trialCredits.credits,
          remainingCredits: trialCredits.credits,
          expiresAt,
          sourceOrderId: null,
        },
      });
      await tx.creditLedgerEntry.create({
        data: {
          workspaceId,
          batchId: batch.id,
          type: LedgerEntryType.GRANT,
          amount: trialCredits.credits,
          balanceAfter: trialCredits.credits,
          reason: '新用户试用积分',
          reference: 'TRIAL_GRANT',
        },
      });
      return created;
    });

    await this.audit.record({
      actorId: user.id,
      actorRole: user.role,
      action: 'USER_REGISTERED',
      targetType: 'User',
      targetId: user.id,
    });

    return this.toAuthUser(user);
  }

  async login(email: string, password: string): Promise<{ token: string; user: AuthUser }> {
    const normalizedEmail = email.trim().toLowerCase();
    const now = Date.now();
    const attempt = this.attempts.get(normalizedEmail);
    if (attempt && attempt.lockedUntil > now) {
      throw new AppError(ErrorCode.RATE_LIMITED, 'Too many login attempts', 429);
    }

    const user = await this.prisma.user.findUnique({ where: { email: normalizedEmail } });
    const valid = user ? await verify(user.passwordHash, password) : false;
    if (!user || !valid) {
      const current = this.attempts.get(normalizedEmail) ?? { count: 0, lockedUntil: 0 };
      current.count += 1;
      if (current.count >= 5) {
        current.lockedUntil = now + 15 * 60 * 1000;
        current.count = 0;
      }
      this.attempts.set(normalizedEmail, current);
      throw new AppError(ErrorCode.UNAUTHORIZED, 'Invalid email or password', 401);
    }

    this.attempts.delete(normalizedEmail);
    const token = randomBytes(32).toString('hex');
    const ttl = this.config.get<number>('sessionTtlSeconds') ?? 2592000;
    await this.prisma.session.create({
      data: {
        tokenHash: this.hashToken(token),
        userId: user.id,
        expiresAt: new Date(now + ttl * 1000),
      },
    });

    await this.audit.record({
      actorId: user.id,
      actorRole: user.role,
      action: 'USER_LOGGED_IN',
      targetType: 'User',
      targetId: user.id,
    });

    return { token, user: await this.toAuthUser(user) };
  }

  async validateSession(token: string): Promise<AuthUser> {
    const session = await this.prisma.session.findUnique({
      where: { tokenHash: this.hashToken(token) },
      include: { user: true },
    });
    if (!session || session.revokedAt || session.expiresAt.getTime() <= Date.now()) {
      throw new AppError(ErrorCode.UNAUTHORIZED, 'Session expired', 401);
    }
    return this.toAuthUser(session.user);
  }

  async logout(token: string): Promise<void> {
    await this.prisma.session.updateMany({
      where: { tokenHash: this.hashToken(token), revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }

  async requestPasswordReset(email: string): Promise<{ devToken?: string }> {
    const normalizedEmail = email.trim().toLowerCase();
    const user = await this.prisma.user.findUnique({ where: { email: normalizedEmail } });
    if (!user) {
      return {};
    }
    const token = randomBytes(32).toString('hex');
    await this.prisma.passwordResetToken.create({
      data: {
        tokenHash: this.hashToken(token),
        userId: user.id,
        expiresAt: new Date(Date.now() + 30 * 60 * 1000),
      },
    });
    this.logger.warn(`Password reset token issued for ${normalizedEmail}: ${token}`);
    await this.audit.record({
      actorId: user.id,
      actorRole: user.role,
      action: 'PASSWORD_RESET_REQUESTED',
      targetType: 'User',
      targetId: user.id,
    });
    return process.env.NODE_ENV === 'production' ? {} : { devToken: token };
  }

  async confirmPasswordReset(token: string, newPassword: string): Promise<void> {
    const reset = await this.prisma.passwordResetToken.findUnique({
      where: { tokenHash: this.hashToken(token) },
    });
    if (!reset || reset.usedAt || reset.expiresAt.getTime() <= Date.now()) {
      throw new AppError(ErrorCode.INVALID_INPUT, 'Reset token invalid or expired', 400);
    }
    const passwordHash = await hash(newPassword);
    await this.prisma.$transaction([
      this.prisma.user.update({ where: { id: reset.userId }, data: { passwordHash } }),
      this.prisma.passwordResetToken.update({ where: { id: reset.id }, data: { usedAt: new Date() } }),
    ]);
    await this.audit.record({
      actorId: reset.userId,
      action: 'PASSWORD_RESET_CONFIRMED',
      targetType: 'User',
      targetId: reset.userId,
    });
  }
}
