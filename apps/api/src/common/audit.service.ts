import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';

export interface AuditContext {
  actorId?: string;
  actorRole?: string;
  action: string;
  targetType: string;
  targetId: string;
  before?: unknown;
  after?: unknown;
  reason?: string;
  requestId?: string;
}

@Injectable()
export class AuditService {
  constructor(private readonly prisma: PrismaService) {}

  async record(context: AuditContext): Promise<void> {
    await this.prisma.auditLog.create({
      data: {
        actorId: context.actorId,
        actorRole: context.actorRole,
        action: context.action,
        targetType: context.targetType,
        targetId: context.targetId,
        before: (context.before ?? undefined) as Prisma.InputJsonValue | undefined,
        after: (context.after ?? undefined) as Prisma.InputJsonValue | undefined,
        reason: context.reason,
        requestId: context.requestId,
      },
    });
  }
}
