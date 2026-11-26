import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { basename } from 'node:path';
import { hash } from '@node-rs/argon2';
import { randomBytes, randomUUID } from 'node:crypto';
import {
  BillingPeriod,
  ConfigStatus,
  CreditBatchType,
  DeletionStatus,
  LedgerEntryType,
  OrderStatus,
  PaymentProvider,
  PlanStatus,
  Prisma,
  ProviderKind,
  Role,
  SkillStatus,
  TaskStatus,
  TaskType,
  User,
} from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { CREDIT_RULES_KEY, creditRules } from '../config/defaults';

const MODEL_ROUTING_KEY = 'models.routing';
const SKILL_DEMOS_KEY = 'skills.demos';
const HOME_VIDEOS_KEY = 'site.home_videos';

const PROMO_EXTENSIONS: Record<string, string> = {
  'video/mp4': '.mp4',
  'video/webm': '.webm',
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/webp': '.webp',
};
import { AuditService } from '../common/audit.service';
import { AppError, ErrorCode } from '../common/errors';
import { CreditsService } from '../credits/credits.service';
import { AuthUser } from '../auth/auth.service';
import { SkillRunnerService } from '../skills/skill-runner.service';
import { StorageProvider } from '../providers/storage.provider';
import {
  AdjustCreditsDto,
  ConfirmManualDto,
  CreateAdminDto,
  CreateBlogDto,
  CreateCreditPackDto,
  CreateDeletionDto,
  CreateMediaUploadDto,
  CreateModelDto,
  CreatePlanDto,
  CreateSkillDto,
  ListAuditLogsQueryDto,
  ListOrdersQueryDto,
  ListQueryDto,
  PutConfigValueDto,
  PutPaymentConfigDto,
  PutSiteSettingDto,
  RefundDto,
  SaveHomeVideosDto,
  SaveSkillDemoDto,
  TierDefaultDto,
  UpdateAdminDto,
  UpdateBlogDto,
  UpdateCreditPackDto,
  UpdateModelDto,
  UpdateModelRoutingDto,
  UpdateModelStatusDto,
  UpdatePlanDto,
  PreviewSkillDto,
  UpdateSkillDto,
  UpdateSkillStatusDto,
  UpdateUserStatusDto,
} from './dto';

interface PageParams {
  page?: number;
  pageSize?: number;
}

function resolvePagination(params?: PageParams) {
  const page = Math.max(1, Math.floor(params?.page ?? 1));
  const pageSize = Math.min(100, Math.max(1, Math.floor(params?.pageSize ?? 20)));
  return { page, pageSize, skip: (page - 1) * pageSize, take: pageSize };
}

function pageResult<T>(items: T[], total: number, page: number, pageSize: number) {
  return { items, total, page, pageSize, totalPages: Math.ceil(total / pageSize) };
}

function invalid(message: string): never {
  throw new AppError(ErrorCode.INVALID_INPUT, message, 400);
}

function notFound(what: string): never {
  throw new AppError(ErrorCode.NOT_FOUND, `${what}不存在`, 404);
}

function conflict(message: string): never {
  throw new AppError(ErrorCode.CONFLICT, message, 409);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Prisma JSON 列不接受 Date 实例等对象，统一序列化为可安全写入的 JSON 值。 */
function asJson(value: unknown): Prisma.InputJsonValue {
  return JSON.parse(
    JSON.stringify(value, (_key, item) => (item instanceof Date ? item.toISOString() : item)),
  ) as Prisma.InputJsonValue;
}

function maskSecretValue(key: string, value: unknown): unknown {
  if (typeof value !== 'string' || !value) {
    return value;
  }
  if (!/secret|key|token|password/i.test(key)) {
    return value;
  }
  if (value.includes('****')) {
    return value;
  }
  return value.length <= 8 ? '****' : `${value.slice(0, 4)}****${value.slice(-4)}`;
}

function publicUser(user: User) {
  return {
    id: user.id,
    email: user.email,
    role: user.role,
    status: user.status,
    displayName: user.displayName,
    lastLoginAt: user.lastLoginAt,
    suspendedAt: user.suspendedAt,
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
  };
}

@Injectable()
export class AdminService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly credits: CreditsService,
    private readonly config: ConfigService,
    private readonly runner: SkillRunnerService,
    private readonly storage: StorageProvider,
  ) {}

  // ---------------------------------------------------------------------------
  // 审计辅助
  // ---------------------------------------------------------------------------
  private async writeAudit(
    actor: AuthUser | undefined,
    action: string,
    targetType: string,
    targetId: string,
    before?: unknown,
    after?: unknown,
    reason?: string,
  ): Promise<void> {
    await this.audit.record({
      actorId: actor?.id,
      actorRole: actor?.role,
      action,
      targetType,
      targetId,
      before: before === undefined ? undefined : asJson(before),
      after: after === undefined ? undefined : asJson(after),
      reason,
    });
  }

  private async assertNotLastSuperAdmin(
    target: User,
    next: { role?: Role; status?: string },
  ): Promise<void> {
    if (target.role !== Role.SUPER_ADMIN || target.status !== 'ACTIVE') {
      return;
    }
    const remainsSuper = (next.role ?? target.role) === Role.SUPER_ADMIN;
    const remainsActive = (next.status ?? target.status) !== 'DISABLED';
    if (remainsSuper && remainsActive) {
      return;
    }
    const activeSuperAdmins = await this.prisma.user.count({
      where: { role: Role.SUPER_ADMIN, status: 'ACTIVE' },
    });
    if (activeSuperAdmins <= 1) {
      conflict('不能降级或停用最后一个超级管理员');
    }
  }

  // ---------------------------------------------------------------------------
  // 概览
  // ---------------------------------------------------------------------------
  async dashboard() {
    const now = new Date();
    const since = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - 29),
    );

    const [
      userCount,
      activeSubscriptions,
      pendingOrders,
      projectCount,
      successfulExports,
      runningTasks,
      failedTasks,
      revenue,
      grantedAgg,
      reservedAgg,
      reversedAgg,
      unusedAgg,
      recentOrders,
      recentTasks,
      recentUsers,
      recentLedger,
    ] = await Promise.all([
      this.prisma.user.count(),
      this.prisma.subscription.count({ where: { status: 'ACTIVE' } }),
      this.prisma.order.count({ where: { status: OrderStatus.PENDING_MANUAL_REVIEW } }),
      this.prisma.project.count({ where: { deletedAt: null } }),
      this.prisma.generationTask.count({
        where: { type: TaskType.RENDER, status: TaskStatus.SUCCEEDED },
      }),
      this.prisma.generationTask.count({ where: { status: TaskStatus.RUNNING } }),
      this.prisma.generationTask.count({ where: { status: TaskStatus.FAILED } }),
      this.prisma.order.aggregate({
        where: { status: OrderStatus.PAID },
        _sum: { amountCny: true },
      }),
      this.prisma.creditLedgerEntry.aggregate({
        where: { type: LedgerEntryType.GRANT },
        _sum: { amount: true },
      }),
      this.prisma.creditLedgerEntry.aggregate({
        where: { type: LedgerEntryType.RESERVE },
        _sum: { amount: true },
      }),
      this.prisma.creditLedgerEntry.aggregate({
        where: { type: LedgerEntryType.REVERSE },
        _sum: { amount: true },
      }),
      this.prisma.creditBatch.aggregate({
        where: { expiresAt: { gt: now }, remainingCredits: { gt: 0 } },
        _sum: { remainingCredits: true },
      }),
      this.prisma.order.findMany({
        where: { createdAt: { gte: since } },
        select: { createdAt: true, amountCny: true, status: true },
      }),
      this.prisma.generationTask.findMany({
        where: { createdAt: { gte: since } },
        select: { createdAt: true, status: true },
      }),
      this.prisma.user.findMany({
        where: { createdAt: { gte: since } },
        select: { createdAt: true },
      }),
      this.prisma.creditLedgerEntry.findMany({
        where: {
          createdAt: { gte: since },
          type: { in: [LedgerEntryType.GRANT, LedgerEntryType.REVERSE] },
        },
        select: { createdAt: true, amount: true },
      }),
    ]);

    const dayIndex = (date: Date) =>
      Math.floor(
        (Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()) -
          since.getTime()) /
          86_400_000,
      );

    const series = Array.from({ length: 30 }, (_, index) => {
      const date = new Date(since.getTime() + index * 86_400_000);
      return {
        date: date.toISOString().slice(0, 10),
        orders: 0,
        revenueCny: 0,
        tasks: 0,
        failedTasks: 0,
        newUsers: 0,
        creditsGranted: 0,
      };
    });

    for (const order of recentOrders) {
      const index = dayIndex(order.createdAt);
      if (index < 0 || index >= 30) continue;
      series[index].orders += 1;
      if (order.status === OrderStatus.PAID) {
        series[index].revenueCny += order.amountCny;
      }
    }
    for (const task of recentTasks) {
      const index = dayIndex(task.createdAt);
      if (index < 0 || index >= 30) continue;
      series[index].tasks += 1;
      if (task.status === TaskStatus.FAILED) series[index].failedTasks += 1;
    }
    for (const user of recentUsers) {
      const index = dayIndex(user.createdAt);
      if (index >= 0 && index < 30) series[index].newUsers += 1;
    }
    for (const entry of recentLedger) {
      const index = dayIndex(entry.createdAt);
      if (index >= 0 && index < 30) series[index].creditsGranted += entry.amount;
    }

    return {
      generatedAt: now.toISOString(),
      counts: {
        users: userCount,
        activeSubscriptions,
        pendingOrders,
        projects: projectCount,
        successfulExports,
        runningTasks,
        failedTasks,
      },
      revenueCny: revenue._sum.amountCny ?? 0,
      credits: {
        granted: grantedAgg._sum.amount ?? 0,
        consumed: -(reservedAgg._sum.amount ?? 0),
        reversed: -(reversedAgg._sum.amount ?? 0),
        unused: unusedAgg._sum.remainingCredits ?? 0,
      },
      timeseries: series,
    };
  }

  // ---------------------------------------------------------------------------
  // 管理员账号
  // ---------------------------------------------------------------------------
  async listAdmins() {
    const admins = await this.prisma.user.findMany({
      where: { role: { not: Role.USER } },
      select: {
        id: true,
        email: true,
        role: true,
        status: true,
        displayName: true,
        lastLoginAt: true,
        createdAt: true,
      },
      orderBy: { createdAt: 'desc' },
    });
    return admins;
  }

  async createAdmin(dto: CreateAdminDto, actor?: AuthUser) {
    const email = dto.email.trim().toLowerCase();
    const existing = await this.prisma.user.findUnique({ where: { email } });
    if (existing) {
      conflict('该邮箱已存在');
    }
    const passwordHash = await hash(dto.password);
    // 管理员同样需要工作区，否则登录后 SessionGuard 无法完成身份装载。
    const user = await this.prisma.user.create({
      data: {
        email,
        passwordHash,
        role: dto.role,
        displayName: dto.displayName?.trim() || null,
        workspace: { create: { name: `${email.split('@')[0]} 的工作区` } },
      },
    });
    const after = publicUser(user);
    await this.writeAudit(actor, 'ADMIN_CREATED', 'User', user.id, undefined, after);
    return after;
  }

  async updateAdmin(id: string, dto: UpdateAdminDto, actor?: AuthUser) {
    const user = await this.prisma.user.findFirst({
      where: { id, role: { not: Role.USER } },
    });
    if (!user) notFound('管理员');
    await this.assertNotLastSuperAdmin(user, { role: dto.role, status: dto.status });

    const before = publicUser(user);
    const updated = await this.prisma.user.update({
      where: { id },
      data: {
        ...(dto.role !== undefined ? { role: dto.role } : {}),
        ...(dto.displayName !== undefined ? { displayName: dto.displayName.trim() || null } : {}),
        ...(dto.status !== undefined
          ? { status: dto.status, suspendedAt: dto.status === 'ACTIVE' ? null : new Date() }
          : {}),
      },
    });
    const after = publicUser(updated);
    await this.writeAudit(actor, 'ADMIN_UPDATED', 'User', id, before, after);
    return after;
  }

  async deleteAdmin(id: string, actor?: AuthUser) {
    const user = await this.prisma.user.findFirst({
      where: { id, role: { not: Role.USER } },
    });
    if (!user) notFound('管理员');
    await this.assertNotLastSuperAdmin(user, { status: 'DISABLED' });

    const before = publicUser(user);
    const updated = await this.prisma.user.update({
      where: { id },
      data: { status: 'DISABLED', suspendedAt: new Date() },
    });
    await this.writeAudit(actor, 'ADMIN_DISABLED', 'User', id, before, publicUser(updated));
    return { ok: true };
  }

  // ---------------------------------------------------------------------------
  // 用户账户
  // ---------------------------------------------------------------------------
  async listUsers(query: ListQueryDto) {
    const { page, pageSize, skip, take } = resolvePagination(query);
    const where: Prisma.UserWhereInput = {};
    if (query.keyword?.trim()) {
      const keyword = query.keyword.trim();
      where.OR = [
        { email: { contains: keyword, mode: 'insensitive' } },
        { displayName: { contains: keyword, mode: 'insensitive' } },
      ];
    }
    if (query.status) where.status = query.status;

    const [users, total] = await Promise.all([
      this.prisma.user.findMany({
        where,
        skip,
        take,
        orderBy: { createdAt: 'desc' },
        include: {
          workspace: {
            include: {
              _count: {
                select: {
                  projects: { where: { deletedAt: null } },
                  orders: true,
                },
              },
            },
          },
        },
      }),
      this.prisma.user.count({ where }),
    ]);

    const items = await Promise.all(
      users.map(async (user) => ({
        ...publicUser(user),
        workspace: user.workspace
          ? { id: user.workspace.id, name: user.workspace.name }
          : null,
        projectCount: user.workspace?._count.projects ?? 0,
        orderCount: user.workspace?._count.orders ?? 0,
        availableCredits: user.workspace
          ? await this.credits.available(user.workspace.id)
          : 0,
      })),
    );
    return pageResult(items, total, page, pageSize);
  }

  async getUser(id: string) {
    const user = await this.prisma.user.findUnique({
      where: { id },
      include: {
        workspace: {
          include: {
            _count: {
              select: {
                projects: { where: { deletedAt: null } },
                orders: true,
                subscriptions: true,
                assets: { where: { deletedAt: null } },
              },
            },
          },
        },
      },
    });
    if (!user) notFound('用户');
    return {
      ...publicUser(user),
      workspace: user.workspace
        ? {
            id: user.workspace.id,
            name: user.workspace.name,
            createdAt: user.workspace.createdAt,
          }
        : null,
      projectCount: user.workspace?._count.projects ?? 0,
      orderCount: user.workspace?._count.orders ?? 0,
      subscriptionCount: user.workspace?._count.subscriptions ?? 0,
      assetCount: user.workspace?._count.assets ?? 0,
      availableCredits: user.workspace
        ? await this.credits.available(user.workspace.id)
        : 0,
    };
  }

  async updateUserStatus(id: string, dto: UpdateUserStatusDto, actor?: AuthUser) {
    const user = await this.prisma.user.findUnique({ where: { id } });
    if (!user) notFound('用户');
    const before = publicUser(user);
    const updated = await this.prisma.user.update({
      where: { id },
      data: {
        status: dto.status,
        suspendedAt: dto.status === 'SUSPENDED' ? new Date() : null,
      },
    });
    await this.writeAudit(
      actor,
      'USER_STATUS_UPDATED',
      'User',
      id,
      before,
      publicUser(updated),
    );
    return publicUser(updated);
  }

  async adjustUserCredits(id: string, dto: AdjustCreditsDto, actor?: AuthUser) {
    if (dto.credits === 0) {
      invalid('调整积分不能为 0');
    }
    const user = await this.prisma.user.findUnique({
      where: { id },
      include: { workspace: true },
    });
    if (!user) notFound('用户');
    if (!user.workspace) {
      conflict('该用户没有工作区，无法调整积分');
    }
    const expiresAt = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000);
    const grantKey = `manual:${id}:${Date.now()}:${randomBytes(6).toString('hex')}`;
    const result = await this.credits.grant({
      workspaceId: user.workspace.id,
      type: CreditBatchType.MANUAL_ADJUSTMENT,
      credits: dto.credits,
      expiresAt,
      grantKey,
      reason: `人工调整：${dto.reason}`,
    });
    await this.writeAudit(
      actor,
      'USER_CREDITS_ADJUSTED',
      'User',
      id,
      undefined,
      { credits: dto.credits, reason: dto.reason, grantKey, ...result },
      dto.reason,
    );
    return {
      ...result,
      available: await this.credits.available(user.workspace.id),
    };
  }

  async listUserAudit(id: string, query: ListQueryDto) {
    const { page, pageSize, skip, take } = resolvePagination(query);
    const where: Prisma.AuditLogWhereInput = { actorId: id };
    const [items, total] = await Promise.all([
      this.prisma.auditLog.findMany({
        where,
        skip,
        take,
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.auditLog.count({ where }),
    ]);
    return pageResult(items, total, page, pageSize);
  }

  async listAuditLogs(query: ListAuditLogsQueryDto) {
    const { page, pageSize, skip, take } = resolvePagination(query);
    const where: Prisma.AuditLogWhereInput = {};
    if (query.action) where.action = query.action;
    if (query.targetType) where.targetType = query.targetType;
    if (query.actorId) where.actorId = query.actorId;
    const [items, total] = await Promise.all([
      this.prisma.auditLog.findMany({
        where,
        skip,
        take,
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.auditLog.count({ where }),
    ]);
    return pageResult(items, total, page, pageSize);
  }

  // ---------------------------------------------------------------------------
  // 套餐
  // ---------------------------------------------------------------------------
  async listPlans() {
    const plans = await this.prisma.plan.findMany({
      include: { tiers: { include: { prices: true }, orderBy: { sortOrder: 'asc' } } },
      orderBy: [{ code: 'asc' }, { version: 'desc' }],
    });
    return plans.map((plan) => ({
      ...plan,
      tiers: plan.tiers.map((tier) => ({
        ...tier,
        prices: Object.fromEntries(
          tier.prices.map((price) => [price.period, price.amountCny]),
        ),
      })),
    }));
  }

  async createPlan(dto: CreatePlanDto, actor?: AuthUser) {
    if (dto.tierDefaults.length === 0) {
      invalid('套餐至少需要一个积分档位');
    }
    const codes = new Set<string>();
    for (const tier of dto.tierDefaults) {
      if (codes.has(tier.code)) {
        invalid(`积分档位 code 重复：${tier.code}`);
      }
      codes.add(tier.code);
    }
    const existing = await this.prisma.plan.findUnique({
      where: { code_version: { code: dto.code, version: 1 } },
    });
    if (existing) {
      conflict(`套餐 ${dto.code} 的第 1 版已存在`);
    }

    const plan = await this.prisma.plan.create({
      data: {
        code: dto.code.trim(),
        name: dto.name.trim(),
        version: 1,
        status: PlanStatus.DRAFT,
        tiers: {
          create: dto.tierDefaults.map((tier: TierDefaultDto, index: number) => ({
            code: tier.code.trim(),
            monthlyCredits: tier.monthlyCredits,
            isDefault: tier.isDefault ?? false,
            sortOrder: index,
            prices: {
              create: [
                { period: BillingPeriod.MONTHLY, amountCny: tier.prices.MONTHLY },
                { period: BillingPeriod.QUARTERLY, amountCny: tier.prices.QUARTERLY },
                { period: BillingPeriod.YEARLY, amountCny: tier.prices.YEARLY },
              ],
            },
          })),
        },
      },
      include: { tiers: { include: { prices: true } } },
    });
    await this.writeAudit(actor, 'PLAN_CREATED', 'Plan', plan.id, undefined, plan);
    return plan;
  }

  /**
   * 修改套餐：已发布或已被订单/订阅引用的版本不原地改，克隆出新版本后发布。
   * 历史版本与其价格快照原样保留，因此已购买套餐不受影响；官网只展示最新版本，新购与续费走新价格。
   */
  async updatePlan(id: string, dto: UpdatePlanDto, actor?: AuthUser) {
    const plan = await this.prisma.plan.findUnique({
      where: { id },
      include: { tiers: { include: { prices: true } } },
    });
    if (!plan) notFound('套餐');
    if (dto.tierDefaults.length === 0) invalid('套餐至少需要一个积分档位');
    const codes = new Set<string>();
    for (const tier of dto.tierDefaults) {
      if (codes.has(tier.code)) invalid(`积分档位 code 重复：${tier.code}`);
      codes.add(tier.code);
    }
    if (dto.tierDefaults.filter((tier) => tier.isDefault).length !== 1) {
      invalid('套餐必须且只能有一个默认档位');
    }

    const [orderCount, subscriptionCount, maxVersion] = await Promise.all([
      this.prisma.order.count({ where: { planVersionId: id } }),
      this.prisma.subscription.count({ where: { planVersionId: id } }),
      this.prisma.plan.aggregate({ where: { code: plan.code }, _max: { version: true } }),
    ]);
    const needNewVersion =
      plan.status !== PlanStatus.DRAFT || orderCount > 0 || subscriptionCount > 0;
    const version = needNewVersion
      ? (maxVersion._max.version ?? plan.version) + 1
      : plan.version;

    const priceCreates = (tier: TierDefaultDto) => [
      { period: BillingPeriod.MONTHLY, amountCny: tier.prices.MONTHLY },
      { period: BillingPeriod.QUARTERLY, amountCny: tier.prices.QUARTERLY },
      { period: BillingPeriod.YEARLY, amountCny: tier.prices.YEARLY },
    ];

    const targetId = await this.prisma.$transaction(async (tx) => {
      if (needNewVersion) {
        const created = await tx.plan.create({
          data: {
            code: plan.code,
            name: dto.name.trim(),
            version,
            status: PlanStatus.DRAFT,
            tiers: {
              create: dto.tierDefaults.map((tier, index) => ({
                code: tier.code.trim(),
                monthlyCredits: tier.monthlyCredits,
                isDefault: tier.isDefault ?? false,
                sortOrder: index,
                prices: { create: priceCreates(tier) },
              })),
            },
          },
        });
        return created.id;
      }

      // 草稿且未被引用，可以安全地重建档位
      await tx.planCreditTier.deleteMany({ where: { planId: id } });
      await tx.plan.update({ where: { id }, data: { name: dto.name.trim() } });
      for (const [index, tier] of dto.tierDefaults.entries()) {
        await tx.planCreditTier.create({
          data: {
            planId: id,
            code: tier.code.trim(),
            monthlyCredits: tier.monthlyCredits,
            isDefault: tier.isDefault ?? false,
            sortOrder: index,
            prices: { create: priceCreates(tier) },
          },
        });
      }
      return id;
    });

    await this.publishPlan(targetId, actor);
    // 同 code 只保留最新的已发布版本对外销售
    await this.prisma.plan.updateMany({
      where: { code: plan.code, status: PlanStatus.PUBLISHED, id: { not: targetId } },
      data: { status: PlanStatus.RETIRED },
    });
    await this.writeAudit(actor, 'PLAN_UPDATED', 'Plan', targetId, {
      id: plan.id,
      name: plan.name,
      version: plan.version,
    }, { id: targetId, name: dto.name, version, newVersion: needNewVersion });

    const updated = await this.prisma.plan.findUnique({
      where: { id: targetId },
      include: { tiers: { include: { prices: true }, orderBy: { sortOrder: 'asc' } } },
    });
    return {
      ...updated!,
      tiers: updated!.tiers.map((tier) => ({
        ...tier,
        prices: Object.fromEntries(tier.prices.map((price) => [price.period, price.amountCny])),
      })),
    };
  }

  async publishPlan(id: string, actor?: AuthUser) {
    const plan = await this.prisma.plan.findUnique({
      where: { id },
      include: { tiers: { include: { prices: true } } },
    });
    if (!plan) notFound('套餐');
    if (plan.tiers.length === 0) {
      invalid('套餐至少需要一个积分档位');
    }
    const defaults = plan.tiers.filter((tier) => tier.isDefault);
    if (defaults.length !== 1) {
      invalid('套餐必须且只能有一个默认档位');
    }

    const periods = [
      BillingPeriod.MONTHLY,
      BillingPeriod.QUARTERLY,
      BillingPeriod.YEARLY,
    ];
    const pricesByTier = new Map<string, Record<string, number>>();
    for (const tier of plan.tiers) {
      const prices: Record<string, number> = {};
      for (const period of periods) {
        const price = tier.prices.find((item) => item.period === period);
        if (!price) {
          invalid(`档位 ${tier.code} 缺少 ${period} 价格`);
        }
        prices[period] = price.amountCny;
      }
      pricesByTier.set(tier.id, prices);
    }

    const sorted = [...plan.tiers].sort((a, b) => a.monthlyCredits - b.monthlyCredits);
    for (let i = 1; i < sorted.length; i += 1) {
      const previous = sorted[i - 1];
      const current = sorted[i];
      if (current.monthlyCredits === previous.monthlyCredits) {
        invalid('各档位月积分数不能相同');
      }
      for (const period of periods) {
        const previousPrice = pricesByTier.get(previous.id)![period];
        const currentPrice = pricesByTier.get(current.id)![period];
        if (currentPrice <= previousPrice) {
          invalid(
            `档位 ${current.code} 的 ${period} 价格必须高于 ${previous.code}（价格需随积分严格递增）`,
          );
        }
      }
    }

    const before = { status: plan.status, publishedAt: plan.publishedAt };
    const publishedAt = new Date();
    const updated = await this.prisma.plan.update({
      where: { id },
      data: { status: PlanStatus.PUBLISHED, publishedAt },
    });
    await this.writeAudit(actor, 'PLAN_PUBLISHED', 'Plan', id, before, {
      status: updated.status,
      publishedAt: updated.publishedAt,
    });
    return updated;
  }

  async retirePlan(id: string, actor?: AuthUser) {
    const plan = await this.prisma.plan.findUnique({ where: { id } });
    if (!plan) notFound('套餐');
    const before = { status: plan.status };
    const updated = await this.prisma.plan.update({
      where: { id },
      data: { status: PlanStatus.RETIRED },
    });
    await this.writeAudit(actor, 'PLAN_RETIRED', 'Plan', id, before, {
      status: updated.status,
    });
    return updated;
  }

  async deletePlanTier(planId: string, tierId: string, actor?: AuthUser) {
    const tier = await this.prisma.planCreditTier.findFirst({
      where: { id: tierId, planId },
      include: { prices: true },
    });
    if (!tier) notFound('套餐档位');
    const [orderCount, subscriptionCount] = await Promise.all([
      this.prisma.order.count({ where: { tierVersionId: tierId } }),
      this.prisma.subscription.count({ where: { creditTierVersionId: tierId } }),
    ]);
    if (orderCount > 0 || subscriptionCount > 0) {
      conflict('该档位已被订单或订阅引用，不能删除');
    }
    const before = { id: tier.id, code: tier.code, prices: tier.prices };
    await this.prisma.$transaction(async (tx) => {
      await tx.planPrice.deleteMany({ where: { tierId } });
      await tx.planCreditTier.delete({ where: { id: tierId } });
    });
    await this.writeAudit(actor, 'PLAN_TIER_DELETED', 'PlanCreditTier', tierId, before, {
      deleted: true,
    });
    return { ok: true };
  }

  // ---------------------------------------------------------------------------
  // 积分包
  // ---------------------------------------------------------------------------
  async listCreditPacks() {
    return this.prisma.creditPack.findMany({ orderBy: { priceCny: 'asc' } });
  }

  async createCreditPack(dto: CreateCreditPackDto, actor?: AuthUser) {
    const existing = await this.prisma.creditPack.findUnique({ where: { code: dto.code } });
    if (existing) conflict(`积分包 ${dto.code} 已存在`);
    const pack = await this.prisma.creditPack.create({
      data: {
        code: dto.code.trim(),
        credits: dto.credits,
        priceCny: dto.priceCny,
        status: dto.status ?? ConfigStatus.ENABLED,
      },
    });
    await this.writeAudit(actor, 'CREDIT_PACK_CREATED', 'CreditPack', pack.id, undefined, pack);
    return pack;
  }

  async updateCreditPack(id: string, dto: UpdateCreditPackDto, actor?: AuthUser) {
    const pack = await this.prisma.creditPack.findUnique({ where: { id } });
    if (!pack) notFound('积分包');
    if (dto.code && dto.code !== pack.code) {
      const duplicate = await this.prisma.creditPack.findUnique({ where: { code: dto.code } });
      if (duplicate) conflict(`积分包 ${dto.code} 已存在`);
    }
    const before = { ...pack };
    const updated = await this.prisma.creditPack.update({
      where: { id },
      data: {
        ...(dto.code !== undefined ? { code: dto.code.trim() } : {}),
        ...(dto.credits !== undefined ? { credits: dto.credits } : {}),
        ...(dto.priceCny !== undefined ? { priceCny: dto.priceCny } : {}),
        ...(dto.status !== undefined ? { status: dto.status } : {}),
      },
    });
    await this.writeAudit(actor, 'CREDIT_PACK_UPDATED', 'CreditPack', id, before, updated);
    return updated;
  }

  async deleteCreditPack(id: string, actor?: AuthUser) {
    const pack = await this.prisma.creditPack.findUnique({ where: { id } });
    if (!pack) notFound('积分包');
    const before = { status: pack.status };
    const updated = await this.prisma.creditPack.update({
      where: { id },
      data: { status: ConfigStatus.DISABLED },
    });
    await this.writeAudit(actor, 'CREDIT_PACK_DISABLED', 'CreditPack', id, before, {
      status: updated.status,
    });
    return { ok: true };
  }

  // ---------------------------------------------------------------------------
  // 订单与核账
  // ---------------------------------------------------------------------------
  private parseOrderFilter<T extends string>(
    value: string | undefined,
    allowed: readonly T[],
    label: string,
  ): T | undefined {
    if (!value) return undefined;
    const found = allowed.find((item) => item === value);
    if (!found) invalid(`${label} 不合法：${value}`);
    return found;
  }

  async listOrders(query: ListOrdersQueryDto) {
    const { page, pageSize, skip, take } = resolvePagination(query);
    const where: Prisma.OrderWhereInput = {};
    const status = this.parseOrderFilter(
      query.status,
      Object.values(OrderStatus),
      '订单状态',
    );
    const provider = this.parseOrderFilter(
      query.provider,
      Object.values(PaymentProvider),
      '支付渠道',
    );
    if (status) where.status = status;
    if (provider) where.provider = provider;
    if (query.kind) where.kind = query.kind;

    const [orders, total] = await Promise.all([
      this.prisma.order.findMany({
        where,
        skip,
        take,
        orderBy: { createdAt: 'desc' },
        include: {
          workspace: {
            include: {
              owner: { select: { id: true, email: true, displayName: true } },
            },
          },
        },
      }),
      this.prisma.order.count({ where }),
    ]);
    return pageResult(orders, total, page, pageSize);
  }

  async getOrder(id: string) {
    const order = await this.prisma.order.findUnique({
      where: { id },
      include: {
        workspace: {
          include: {
            owner: { select: { id: true, email: true, displayName: true } },
          },
        },
        plan: true,
        tier: true,
        creditPack: true,
        subscription: true,
      },
    });
    if (!order) notFound('订单');
    return order;
  }

  async confirmManualOrder(id: string, dto: ConfirmManualDto, actor?: AuthUser) {
    const order = await this.prisma.order.findUnique({ where: { id } });
    if (!order) notFound('订单');
    if (order.status !== OrderStatus.PENDING_MANUAL_REVIEW) {
      conflict('只有待人工核账的订单可以确认');
    }
    const before = { status: order.status, reviewNote: order.reviewNote };
    const now = new Date();
    await this.prisma.$transaction(async (tx) => {
      const updated = await tx.order.updateMany({
        where: { id, status: OrderStatus.PENDING_MANUAL_REVIEW },
        data: {
          status: OrderStatus.PAID,
          paidAt: now,
          reviewedBy: actor?.id ?? null,
          reviewedAt: now,
          reviewNote: dto.reviewNote,
        },
      });
      if (updated.count !== 1) {
        conflict('订单状态已变更，请刷新后重试');
      }
      await tx.outboxEvent.create({
        data: {
          aggregateType: 'Order',
          aggregateId: id,
          eventType: 'ORDER_CONFIRMED',
          payload: asJson({ orderId: id }),
        },
      });
    });
    await this.writeAudit(
      actor,
      'ORDER_CONFIRMED_MANUAL',
      'Order',
      id,
      before,
      {
        status: OrderStatus.PAID,
        paidAt: now,
        reviewedBy: actor?.id,
        reviewedAt: now,
        reviewNote: dto.reviewNote,
      },
      dto.reviewNote,
    );
    return { ok: true, orderId: id, status: OrderStatus.PAID };
  }

  async refundOrder(id: string, dto: RefundDto, actor?: AuthUser) {
    const order = await this.prisma.order.findUnique({ where: { id } });
    if (!order) notFound('订单');
    if (order.status !== OrderStatus.PAID) {
      conflict('只有已支付订单可以退款');
    }
    const before = { status: order.status, refundReason: order.refundReason };
    const refundedAt = new Date();
    await this.prisma.$transaction(async (tx) => {
      const updated = await tx.order.updateMany({
        where: { id, status: OrderStatus.PAID },
        data: {
          status: OrderStatus.REFUNDED,
          refundReason: dto.reason,
          refundedAt,
        },
      });
      if (updated.count !== 1) {
        conflict('订单状态已变更，请刷新后重试');
      }
      await tx.outboxEvent.create({
        data: {
          aggregateType: 'Order',
          aggregateId: id,
          eventType: 'ORDER_REFUNDED',
          payload: asJson({ orderId: id }),
        },
      });
    });
    await this.writeAudit(
      actor,
      'ORDER_REFUNDED',
      'Order',
      id,
      before,
      { status: OrderStatus.REFUNDED, refundReason: dto.reason, refundedAt },
      dto.reason,
    );
    return { ok: true, orderId: id, status: OrderStatus.REFUNDED };
  }

  // ---------------------------------------------------------------------------
  // 支付配置 / 积分规则 / 站点设置（ConfigSetting）
  // ---------------------------------------------------------------------------
  private async upsertSetting(
    key: string,
    category: string,
    value: Record<string, unknown>,
  ) {
    const existing = await this.prisma.configSetting.findUnique({ where: { key } });
    if (existing) {
      return this.prisma.configSetting.update({
        where: { key },
        data: { value: asJson(value), category, version: { increment: 1 } },
      });
    }
    return this.prisma.configSetting.create({
      data: { key, category, value: asJson(value), version: 1 },
    });
  }

  async listPaymentConfigs() {
    return this.prisma.configSetting.findMany({
      where: { category: 'payment' },
      orderBy: { key: 'asc' },
    });
  }

  async putPaymentConfig(provider: string, dto: PutPaymentConfigDto, actor?: AuthUser) {
    const normalized = provider.trim().toUpperCase();
    if (!Object.values(PaymentProvider).includes(normalized as PaymentProvider)) {
      invalid(`不支持的支付渠道：${provider}`);
    }
    const key = `payment.${normalized}`;
    const existing = await this.prisma.configSetting.findUnique({ where: { key } });
    const rawValue: Record<string, unknown> = isRecord(existing?.value)
      ? { ...existing!.value }
      : {};
    const patch: Record<string, unknown> = {
      ...(dto.enabled !== undefined ? { enabled: dto.enabled } : {}),
      ...(dto.merchantId !== undefined ? { merchantId: dto.merchantId } : {}),
      ...(dto.sandbox !== undefined ? { sandbox: dto.sandbox } : {}),
      ...(dto.callbackUrl !== undefined ? { callbackUrl: dto.callbackUrl } : {}),
      ...(dto.offlineQrKey !== undefined ? { offlineQrKey: dto.offlineQrKey } : {}),
      ...(dto.offlineNote !== undefined ? { offlineNote: dto.offlineNote } : {}),
    };
    const value: Record<string, unknown> = { ...rawValue };
    for (const [field, fieldValue] of Object.entries(patch)) {
      value[field] = maskSecretValue(field, fieldValue);
    }
    const setting = await this.upsertSetting(key, 'payment', value);
    await this.writeAudit(
      actor,
      'PAYMENT_CONFIG_UPDATED',
      'ConfigSetting',
      setting.id,
      existing ? { key: existing.key, value: existing.value } : undefined,
      { key: setting.key, value: setting.value },
    );
    return setting;
  }

  async listCreditRules() {
    // 积分规则只有一份：credits.rules。之前按 category='credit_rules' 查导致页面空白。
    const existing = await this.prisma.configSetting.findUnique({ where: { key: CREDIT_RULES_KEY } });
    if (existing) return [existing];
    const created = await this.prisma.configSetting.create({
      data: { key: CREDIT_RULES_KEY, category: 'credits', value: asJson(creditRules), version: 1 },
    });
    return [created];
  }

  async putCreditRule(key: string, dto: PutConfigValueDto, actor?: AuthUser) {
    if (!key.trim()) invalid('规则 key 不能为空');
    const existing = await this.prisma.configSetting.findUnique({ where: { key } });
    const setting = await this.upsertSetting(key, 'credits', dto.value);
    await this.writeAudit(
      actor,
      'CREDIT_RULE_UPDATED',
      'ConfigSetting',
      setting.id,
      existing ? { key: existing.key, value: existing.value } : undefined,
      { key: setting.key, value: setting.value },
    );
    return setting;
  }

  async listSiteSettings() {
    return this.prisma.configSetting.findMany({
      where: { category: { in: ['oss', 'site'] } },
      orderBy: { key: 'asc' },
    });
  }

  async putSiteSetting(key: string, dto: PutSiteSettingDto, actor?: AuthUser) {
    if (!key.trim()) invalid('设置 key 不能为空');
    const category = dto.category ?? 'site';
    const raw = dto.value;
    let value: Prisma.InputJsonValue;

    if (key === 'site.faq') {
      if (!Array.isArray(raw) || raw.length === 0) invalid('常见问题至少要保留一条');
      const faqs = raw.map((item) => {
        if (!isRecord(item)) invalid('每条常见问题都必须是对象');
        const question = String(item.question ?? '').trim();
        const answer = String(item.answer ?? '').trim();
        if (!question || !answer) invalid('常见问题的 question 与 answer 都不能为空');
        return { question, answer };
      });
      value = asJson(faqs);
    } else if (Array.isArray(raw)) {
      invalid(`${key} 的配置值必须是 JSON 对象`);
    } else if (isRecord(raw)) {
      const sanitized: Record<string, unknown> = {};
      for (const [field, fieldValue] of Object.entries(raw)) {
        sanitized[field] = maskSecretValue(field, fieldValue);
      }
      value = asJson(sanitized);
    } else {
      invalid(`${key} 的配置值必须是 JSON 对象`);
    }

    const existing = await this.prisma.configSetting.findUnique({ where: { key } });
    const setting = await this.upsertSetting(key, category, value as unknown as Record<string, unknown>);
    await this.writeAudit(
      actor,
      'SITE_SETTING_UPDATED',
      'ConfigSetting',
      setting.id,
      existing ? { key: existing.key, value: existing.value } : undefined,
      { key: setting.key, value: setting.value },
    );
    return setting;
  }

  // ---------------------------------------------------------------------------
  // 模型配置
  // ---------------------------------------------------------------------------
  async listModels() {
    return this.prisma.providerConfig.findMany({ orderBy: { createdAt: 'desc' } });
  }

  async createModel(dto: CreateModelDto, actor?: AuthUser) {
    const latest = await this.prisma.providerConfig.findFirst({
      where: { kind: dto.kind, code: dto.code },
      orderBy: { version: 'desc' },
    });
    const model = await this.prisma.providerConfig.create({
      data: {
        kind: dto.kind,
        code: dto.code.trim(),
        version: (latest?.version ?? 0) + 1,
        name: dto.name.trim(),
        modelId: dto.modelId.trim(),
        capabilities: dto.capabilities ? asJson(dto.capabilities) : undefined,
        costConfig: dto.costConfig ? asJson(dto.costConfig) : undefined,
        secretRef: dto.apiKeyRef?.trim() || null,
        weight: dto.weight ?? 1,
        status: ConfigStatus.TESTING,
      },
    });
    await this.writeAudit(actor, 'MODEL_CREATED', 'ProviderConfig', model.id, undefined, model);
    return model;
  }

  async updateModelStatus(id: string, dto: UpdateModelStatusDto, actor?: AuthUser) {
    const model = await this.prisma.providerConfig.findUnique({ where: { id } });
    if (!model) notFound('模型配置');
    const before = { status: model.status };
    const updated = await this.prisma.providerConfig.update({
      where: { id },
      data: { status: dto.status },
    });
    await this.writeAudit(actor, 'MODEL_STATUS_UPDATED', 'ProviderConfig', id, before, {
      status: updated.status,
    });
    return updated;
  }

  async updateModel(id: string, dto: UpdateModelDto, actor?: AuthUser) {
    const model = await this.prisma.providerConfig.findUnique({ where: { id } });
    if (!model) notFound('模型配置');
    const before = { ...model };
    const updated = await this.prisma.providerConfig.update({
      where: { id },
      data: {
        ...(dto.kind !== undefined ? { kind: dto.kind } : {}),
        ...(dto.code !== undefined ? { code: dto.code.trim() } : {}),
        ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
        ...(dto.modelId !== undefined ? { modelId: dto.modelId.trim() } : {}),
        ...(dto.capabilities !== undefined ? { capabilities: asJson(dto.capabilities) } : {}),
        ...(dto.costConfig !== undefined ? { costConfig: asJson(dto.costConfig) } : {}),
        ...(dto.apiKeyRef !== undefined ? { secretRef: dto.apiKeyRef.trim() || null } : {}),
        ...(dto.weight !== undefined ? { weight: dto.weight } : {}),
      },
    });
    await this.writeAudit(actor, 'MODEL_UPDATED', 'ProviderConfig', id, before, updated);
    return updated;
  }

  async getModelRouting() {
    const setting = await this.prisma.configSetting.findUnique({ where: { key: MODEL_ROUTING_KEY } });
    const affinityEnabled = !setting || !isRecord(setting.value) || setting.value.affinityEnabled !== false;
    return { affinityEnabled };
  }

  async updateModelRouting(dto: UpdateModelRoutingDto, actor?: AuthUser) {
    const before = await this.getModelRouting();
    const setting = await this.upsertSetting(MODEL_ROUTING_KEY, 'models', { affinityEnabled: dto.affinityEnabled });
    await this.writeAudit(actor, 'MODEL_ROUTING_UPDATED', 'ConfigSetting', setting.id, before, {
      affinityEnabled: dto.affinityEnabled,
    });
    return { affinityEnabled: dto.affinityEnabled };
  }

  private sanitizeError(error: unknown): string {
    const secrets = [
      this.config.get<string>('deepseek.apiKey'),
      this.config.get<string>('dashscope.apiKey'),
    ].filter((value): value is string => Boolean(value));
    let message = error instanceof Error ? error.message : String(error);
    for (const secret of secrets) {
      message = message.split(secret).join('***');
    }
    return message.slice(0, 300);
  }

  async testModel(id: string, actor?: AuthUser) {
    const model = await this.prisma.providerConfig.findUnique({ where: { id } });
    if (!model) notFound('模型配置');

    let ok = false;
    let error: string | undefined;

    if (model.kind === ProviderKind.TEXT) {
      const apiKey = this.config.get<string>('deepseek.apiKey') ?? '';
      if (!apiKey) {
        error = 'DEEPSEEK_API_KEY 未配置';
      } else {
        try {
          const baseUrl = (this.config.get<string>('deepseek.baseUrl') ?? 'https://api.deepseek.com')
            .replace(/\/$/, '');
          const response = await fetch(`${baseUrl}/chat/completions`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${apiKey}`,
            },
            body: JSON.stringify({
              model: model.modelId || this.config.get<string>('deepseek.model') || 'deepseek-chat',
              messages: [{ role: 'user', content: 'ping' }],
              max_tokens: 1,
              stream: false,
            }),
            signal: AbortSignal.timeout(10_000),
          });
          if (response.ok) {
            ok = true;
          } else {
            error = `文本模型连通性测试失败（HTTP ${response.status}）`;
          }
        } catch (caught) {
          ok = false;
          error = this.sanitizeError(caught);
        }
      }
    } else if (model.kind === ProviderKind.TTS) {
      const apiKey = this.config.get<string>('dashscope.apiKey') ?? '';
      if (!apiKey) {
        error = 'DASHSCOPE_API_KEY 未配置';
      } else {
        ok = true;
      }
    } else {
      ok = false;
      error = 'VIDEO 模型连通性测试尚未配置';
    }

    const testedAt = new Date();
    const capabilities = isRecord(model.capabilities) ? { ...model.capabilities } : {};
    capabilities.testResult = {
      ok,
      error: error ?? null,
      testedAt: testedAt.toISOString(),
    };
    await this.prisma.providerConfig.update({
      where: { id },
      data: { testedAt, capabilities: asJson(capabilities) },
    });
    await this.writeAudit(
      actor,
      'MODEL_TESTED',
      'ProviderConfig',
      id,
      { capabilities: model.capabilities, testedAt: model.testedAt },
      { capabilities, testedAt },
    );
    return { ok, ...(error ? { error } : {}) };
  }

  // ---------------------------------------------------------------------------
  // Skills
  // ---------------------------------------------------------------------------
  async listSkillDemos(): Promise<Record<string, string>> {
    const setting = await this.prisma.configSetting.findUnique({ where: { key: SKILL_DEMOS_KEY } });
    if (!setting || !isRecord(setting.value)) return {};
    const out: Record<string, string> = {};
    for (const [code, value] of Object.entries(setting.value)) {
      if (typeof value === 'string' && value.trim()) out[code] = value.trim();
    }
    return out;
  }

  async saveSkillDemo(dto: SaveSkillDemoDto, actor?: AuthUser) {
    const demos = await this.listSkillDemos();
    const before = { ...demos };
    demos[dto.code.trim()] = dto.objectKey.trim();
    const setting = await this.upsertSetting(SKILL_DEMOS_KEY, 'skills', demos as Record<string, unknown>);
    await this.writeAudit(actor, 'SKILL_DEMO_UPDATED', 'ConfigSetting', setting.id, before, demos);
    return { code: dto.code.trim(), objectKey: dto.objectKey.trim() };
  }

  async listHomeVideos(): Promise<Array<Record<string, string>>> {
    const setting = await this.prisma.configSetting.findUnique({ where: { key: HOME_VIDEOS_KEY } });
    if (!setting || !Array.isArray(setting.value)) return [];
    return setting.value
      .filter((item) => item && typeof item === 'object' && !Array.isArray(item))
      .map((item) => {
        const row = item as Record<string, unknown>;
        return {
          title: String(row.title ?? '').trim(),
          subtitle: String(row.subtitle ?? '').trim(),
          description: String(row.description ?? '').trim(),
          badge: String(row.badge ?? '').trim(),
          objectKey: String(row.objectKey ?? '').trim(),
        };
      })
      .filter((item) => item.title && item.objectKey);
  }

  async saveHomeVideos(dto: SaveHomeVideosDto, actor?: AuthUser) {
    const before = await this.listHomeVideos();
    const items = (dto.items ?? []).slice(0, 12).map((row) => ({
      title: String(row.title ?? '').trim().slice(0, 60),
      subtitle: String(row.subtitle ?? '').trim().slice(0, 80),
      description: String(row.description ?? '').trim().slice(0, 160),
      badge: String(row.badge ?? '').trim().slice(0, 20),
      objectKey: String(row.objectKey ?? '').trim(),
    })).filter((item) => item.title && item.objectKey);
    if (items.length === 0) invalid('至少需要一条有效的首页演示视频');
    const setting = await this.upsertSetting(HOME_VIDEOS_KEY, 'site', items as unknown as Record<string, unknown>);
    await this.writeAudit(actor, 'HOME_VIDEOS_UPDATED', 'ConfigSetting', setting.id, before, items);
    return { items };
  }

  async createMediaUpload(dto: CreateMediaUploadDto) {
    const ext = PROMO_EXTENSIONS[dto.mimeType];
    if (!ext) invalid(`不支持的文件类型：${dto.mimeType}`);
    if (dto.sizeBytes > 200 * 1024 * 1024) invalid('演示文件不能超过 200MB');
    const scope = dto.scope === 'home' ? 'home' : 'skill';
    const objectKey = `promo/${scope}/${randomUUID()}${ext}`;
    const authorization = await this.storage.createUploadUrl(objectKey, dto.mimeType, dto.sizeBytes);
    return { ...authorization, objectKey };
  }

  async listSkills() {
    const stored = await this.prisma.skillVersion.findMany({ orderBy: { createdAt: 'desc' } });
    const demos = await this.listSkillDemos();
    // 平台真正在用的 skill 是 SkillRunner 里注册的内置清单（17 个）+ 数据库里自定义的版本。
    // 之前管理页只读数据库，所以只看到几条种子数据。
    const builtins = this.runner.listSkills().map((skill) => ({
      id: `builtin:${skill.code}`,
      code: skill.code,
      name: skill.code,
      description: skill.description ?? '',
      version: skill.version,
      status: 'PUBLISHED',
      source: 'BUILTIN',
      inputs: skill.inputs,
      inputDocs: skill.inputDocs ?? {},
      template: skill.template,
      manifest: {
        name: skill.code,
        description: skill.description ?? '',
        inputs: skill.inputs,
        inputDocs: skill.inputDocs ?? {},
        template: skill.template,
      },
      demoObjectKey: demos[skill.code] ?? null,
      license: '平台内置',
      testedAt: null,
      createdAt: null,
    }));
    const rows = [
      ...builtins,
      ...stored.map((skill) => ({
        ...skill,
        description: isRecord(skill.manifest) && typeof skill.manifest.description === 'string'
          ? skill.manifest.description : '',
        source: 'DATABASE',
        demoObjectKey: demos[skill.code] ?? skill.demoObjectKey ?? null,
      })),
    ];
    return Promise.all(rows.map(async (row) => {
      const objectKey = row.demoObjectKey as string | null;
      const demoUrl = objectKey
        ? await this.storage.createDownloadUrl(objectKey).catch(() => null)
        : null;
      return { ...row, demoUrl };
    }));
  }

  async createSkill(dto: CreateSkillDto, actor?: AuthUser) {
    const existing = await this.prisma.skillVersion.findFirst({
      where: { code: dto.code, version: 1 },
    });
    if (existing) conflict(`技能 ${dto.code} 的第 1 版已存在`);
    const skill = await this.prisma.skillVersion.create({
      data: {
        code: dto.code.trim(),
        version: 1,
        name: dto.name.trim(),
        manifest: asJson(dto.manifest),
        demoObjectKey: dto.demoObjectKey?.trim() || null,
        license: dto.license?.trim() || null,
        status: SkillStatus.DRAFT,
      },
    });
    await this.writeAudit(actor, 'SKILL_CREATED', 'SkillVersion', skill.id, undefined, skill);
    return skill;
  }

  async publishSkill(id: string, actor?: AuthUser) {
    const skill = await this.prisma.skillVersion.findUnique({ where: { id } });
    if (!skill) notFound('技能');
    const manifest = skill.manifest;
    if (
      !isRecord(manifest) ||
      typeof manifest.name !== 'string' ||
      !manifest.name.trim() ||
      typeof manifest.description !== 'string' ||
      !manifest.description.trim()
    ) {
      invalid('manifest 必须包含非空的 name 与 description 字段');
    }
    if (!skill.demoObjectKey?.trim()) {
      invalid('发布技能前必须提供 demoObjectKey');
    }
    const before = { status: skill.status };
    const updated = await this.prisma.skillVersion.update({
      where: { id },
      data: {
        status: SkillStatus.PUBLISHED,
        testedAt: skill.testedAt ?? new Date(),
      },
    });
    await this.writeAudit(actor, 'SKILL_PUBLISHED', 'SkillVersion', id, before, {
      status: updated.status,
      testedAt: updated.testedAt,
    });
    return updated;
  }

  async updateSkillStatus(id: string, dto: UpdateSkillStatusDto, actor?: AuthUser) {
    const skill = await this.prisma.skillVersion.findUnique({ where: { id } });
    if (!skill) notFound('技能');
    const before = { status: skill.status };
    const updated = await this.prisma.skillVersion.update({
      where: { id },
      data: { status: dto.status },
    });
    await this.writeAudit(actor, 'SKILL_STATUS_UPDATED', 'SkillVersion', id, before, {
      status: updated.status,
    });
    return updated;
  }

  async deleteSkill(id: string, actor?: AuthUser) {
    const skill = await this.prisma.skillVersion.findUnique({ where: { id } });
    if (!skill) notFound('技能');
    const before = { status: skill.status };
    const updated = await this.prisma.skillVersion.update({
      where: { id },
      data: { status: SkillStatus.RETIRED },
    });
    await this.writeAudit(actor, 'SKILL_RETIRED', 'SkillVersion', id, before, {
      status: updated.status,
    });
    return { ok: true };
  }

  async updateSkill(id: string, dto: UpdateSkillDto, actor?: AuthUser) {
    const skill = await this.prisma.skillVersion.findUnique({ where: { id } });
    if (!skill) notFound('技能');
    const before = { ...skill };
    const updated = await this.prisma.skillVersion.update({
      where: { id },
      data: {
        ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
        ...(dto.manifest !== undefined ? { manifest: asJson(dto.manifest) } : {}),
        ...(dto.demoObjectKey !== undefined ? { demoObjectKey: dto.demoObjectKey.trim() || null } : {}),
        ...(dto.license !== undefined ? { license: dto.license.trim() || null } : {}),
      },
    });
    await this.writeAudit(actor, 'SKILL_UPDATED', 'SkillVersion', id, before, updated);
    return updated;
  }

  async previewSkill(dto: PreviewSkillDto, actor?: AuthUser) {
    const allowed = new Set(this.runner.listSkills().map((item) => item.code));
    if (!allowed.has(dto.code)) invalid(`未注册的 skill：${dto.code}`);
    const execution = await this.runner.run({
      skillCode: dto.code,
      inputs: dto.inputs ?? {},
      render: {
        durationSec: dto.durationSec ?? 5,
        fps: 24,
        width: 540,
        height: 960,
      },
      workspaceId: actor?.workspaceId ?? 'admin',
    });
    if (!execution.ok || !execution.outputPath) {
      invalid(`预览渲染失败：${execution.error ?? '未知错误'}`);
    }
    const file = basename(execution.outputPath);
    return { file, url: `/api/v1/skills/artifacts/${file}` };
  }

  // ---------------------------------------------------------------------------
  // Blog
  // ---------------------------------------------------------------------------
  async listBlogs(query: ListQueryDto) {
    const { page, pageSize, skip, take } = resolvePagination(query);
    const where: Prisma.BlogPostWhereInput = {};
    if (query.keyword?.trim()) {
      const keyword = query.keyword.trim();
      where.OR = [
        { title: { contains: keyword, mode: 'insensitive' } },
        { slug: { contains: keyword, mode: 'insensitive' } },
      ];
    }
    if (query.status) where.status = query.status;
    const [items, total] = await Promise.all([
      this.prisma.blogPost.findMany({
        where,
        skip,
        take,
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.blogPost.count({ where }),
    ]);
    return pageResult(items, total, page, pageSize);
  }

  async createBlog(dto: CreateBlogDto, actor?: AuthUser) {
    const existing = await this.prisma.blogPost.findUnique({ where: { slug: dto.slug } });
    if (existing) conflict(`slug ${dto.slug} 已存在`);
    const blog = await this.prisma.blogPost.create({
      data: {
        title: dto.title.trim(),
        slug: dto.slug.trim(),
        summary: dto.summary?.trim() || null,
        content: dto.content,
        coverKey: dto.coverKey?.trim() || null,
        author: dto.author?.trim() || null,
        tags: dto.tags ? asJson(dto.tags) : undefined,
        seo: dto.seo ? asJson(dto.seo) : undefined,
        status: 'DRAFT',
      },
    });
    await this.writeAudit(actor, 'BLOG_CREATED', 'BlogPost', blog.id, undefined, blog);
    return blog;
  }

  async updateBlog(id: string, dto: UpdateBlogDto, actor?: AuthUser) {
    const blog = await this.prisma.blogPost.findUnique({ where: { id } });
    if (!blog) notFound('动态文章');
    if (dto.slug && dto.slug !== blog.slug) {
      const duplicate = await this.prisma.blogPost.findUnique({ where: { slug: dto.slug } });
      if (duplicate) conflict(`slug ${dto.slug} 已存在`);
    }
    const before = { ...blog };
    const updated = await this.prisma.blogPost.update({
      where: { id },
      data: {
        ...(dto.title !== undefined ? { title: dto.title.trim() } : {}),
        ...(dto.slug !== undefined ? { slug: dto.slug.trim() } : {}),
        ...(dto.summary !== undefined ? { summary: dto.summary.trim() || null } : {}),
        ...(dto.content !== undefined ? { content: dto.content } : {}),
        ...(dto.coverKey !== undefined ? { coverKey: dto.coverKey.trim() || null } : {}),
        ...(dto.author !== undefined ? { author: dto.author.trim() || null } : {}),
        ...(dto.tags !== undefined ? { tags: asJson(dto.tags) } : {}),
        ...(dto.seo !== undefined ? { seo: asJson(dto.seo) } : {}),
        version: { increment: 1 },
      },
    });
    await this.writeAudit(actor, 'BLOG_UPDATED', 'BlogPost', id, before, updated);
    return updated;
  }

  async publishBlog(id: string, actor?: AuthUser) {
    const blog = await this.prisma.blogPost.findUnique({ where: { id } });
    if (!blog) notFound('动态文章');
    if (!blog.title.trim() || !blog.slug.trim() || !blog.content.trim()) {
      invalid('发布前必须填写标题、slug 与正文');
    }
    const duplicate = await this.prisma.blogPost.findFirst({
      where: { slug: blog.slug, id: { not: id } },
    });
    if (duplicate) {
      invalid(`slug ${blog.slug} 已被其他文章使用`);
    }
    const before = { status: blog.status, publishedAt: blog.publishedAt };
    const publishedAt = new Date();
    const updated = await this.prisma.blogPost.update({
      where: { id },
      data: { status: 'PUBLISHED', publishedAt },
    });
    await this.writeAudit(actor, 'BLOG_PUBLISHED', 'BlogPost', id, before, {
      status: updated.status,
      publishedAt: updated.publishedAt,
    });
    return updated;
  }

  async offlineBlog(id: string, actor?: AuthUser) {
    const blog = await this.prisma.blogPost.findUnique({ where: { id } });
    if (!blog) notFound('动态文章');
    const before = { status: blog.status };
    const updated = await this.prisma.blogPost.update({
      where: { id },
      data: { status: 'OFFLINE' },
    });
    await this.writeAudit(actor, 'BLOG_OFFLINED', 'BlogPost', id, before, {
      status: updated.status,
    });
    return updated;
  }

  async deleteBlog(id: string, actor?: AuthUser) {
    const blog = await this.prisma.blogPost.findUnique({ where: { id } });
    if (!blog) notFound('动态文章');
    const before = { status: blog.status };
    const updated = await this.prisma.blogPost.update({
      where: { id },
      data: { status: 'OFFLINE' },
    });
    await this.writeAudit(actor, 'BLOG_DELETED', 'BlogPost', id, before, {
      status: updated.status,
      softDeleted: true,
    });
    return { ok: true };
  }

  // ---------------------------------------------------------------------------
  // 数据删除
  // ---------------------------------------------------------------------------
  async listDeletions(query: ListQueryDto) {
    const { page, pageSize, skip, take } = resolvePagination(query);
    const where: Prisma.DataDeletionTaskWhereInput = {};
    if (query.status) {
      const status = this.parseOrderFilter(
        query.status,
        Object.values(DeletionStatus),
        '删除任务状态',
      );
      if (status) where.status = status;
    }
    const [items, total] = await Promise.all([
      this.prisma.dataDeletionTask.findMany({
        where,
        skip,
        take,
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.dataDeletionTask.count({ where }),
    ]);
    return pageResult(items, total, page, pageSize);
  }

  async createDeletion(dto: CreateDeletionDto, actor?: AuthUser) {
    const workspace = await this.prisma.workspace.findUnique({
      where: { id: dto.workspaceId },
    });
    if (!workspace) notFound('工作区');
    const scheduledAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
    const task = await this.prisma.dataDeletionTask.create({
      data: {
        workspaceId: dto.workspaceId,
        targetType: dto.targetType.trim(),
        targetId: dto.targetId.trim(),
        status: DeletionStatus.PENDING,
        scheduledAt,
      },
    });
    await this.writeAudit(actor, 'DELETION_TASK_CREATED', 'DataDeletionTask', task.id, undefined, task);
    return task;
  }

  // ---------------------------------------------------------------------------
  // 项目监控
  // ---------------------------------------------------------------------------
  async listAdminProjects(query: {
    page?: number; pageSize?: number; keyword?: string; stage?: string; workspaceId?: string;
  }) {
    const page = Math.max(1, Number(query.page) || 1);
    const pageSize = Math.min(100, Math.max(1, Number(query.pageSize) || 20));
    const where: any = {};
    if (query.keyword?.trim()) {
      const kw = query.keyword.trim();
      where.OR = [
        { title: { contains: kw, mode: 'insensitive' } },
        { workspace: { owner: { email: { contains: kw, mode: 'insensitive' } } } },
        { articleSource: { title: { contains: kw, mode: 'insensitive' } } },
      ];
    }
    if (query.stage) where.stage = query.stage;
    if (query.workspaceId) where.workspaceId = query.workspaceId;

    const [rows, total] = await Promise.all([
      this.prisma.project.findMany({
        where,
        skip: (page - 1) * pageSize,
        take: pageSize,
        orderBy: { updatedAt: 'desc' },
        select: {
          id: true,
          title: true,
          stage: true,
          aspectRatio: true,
          createdAt: true,
          updatedAt: true,
          deletedAt: true,
          textModelCode: true,
          ttsModelCode: true,
          workspace: {
            select: { id: true, name: true, owner: { select: { email: true } } },
          },
          articleSource: { select: { title: true, url: true } },
          _count: { select: { scripts: true, shots: true, audios: true, tasks: true } },
        },
      }),
      this.prisma.project.count({ where }),
    ]);

    const items = await Promise.all(rows.map(async (row) => {
      const [confirmedShots, failedTasks] = await Promise.all([
        this.prisma.shot.count({ where: { projectId: row.id, confirmed: true } }),
        this.prisma.generationTask.count({ where: { projectId: row.id, status: 'FAILED' } }),
      ]);
      return {
        ...row,
        ownerEmail: row.workspace.owner.email,
        articleTitle: row.articleSource?.title ?? null,
        articleUrl: row.articleSource?.url ?? null,
        shotCount: row._count.shots,
        confirmedShots,
        scriptCount: row._count.scripts,
        audioCount: row._count.audios,
        taskCount: row._count.tasks,
        failedTasks,
      };
    }));
    return pageResult(items, total, page, pageSize);
  }

  async getAdminProject(id: string) {
    const project = await this.prisma.project.findUnique({
      where: { id },
      include: {
        workspace: { include: { owner: { select: { id: true, email: true, displayName: true } } } },
        articleSource: true,
        scripts: { orderBy: { version: 'desc' }, take: 5 },
        audios: { orderBy: { version: 'desc' }, take: 5 },
        shots: { orderBy: { ordinal: 'asc' } },
      },
    });
    if (!project) notFound('项目');

    const [tasks, failedTasks, assets] = await Promise.all([
      this.prisma.generationTask.findMany({
        where: { projectId: id },
        orderBy: { createdAt: 'desc' },
        take: 50,
        select: {
          id: true, type: true, status: true, errorCode: true, errorMessage: true,
          creditsReserved: true, creditsSettled: true, createdAt: true, updatedAt: true,
        },
      }),
      this.prisma.generationTask.count({ where: { projectId: id, status: 'FAILED' } }),
      this.prisma.asset.findMany({
        where: { workspaceId: project.workspaceId, deletedAt: null },
        orderBy: { createdAt: 'desc' },
        take: 30,
        select: { id: true, name: true, objectKey: true, mimeType: true, sizeBytes: true, createdAt: true },
      }),
    ]);

    const withUrl = async <T extends { objectKey: string }>(item: T) => ({
      ...item,
      url: await this.storage.createDownloadUrl(item.objectKey).catch(() => null),
    });

    return {
      project: {
        id: project.id,
        title: project.title,
        stage: project.stage,
        aspectRatio: project.aspectRatio,
        scriptMode: project.scriptMode,
        language: project.language,
        createdAt: project.createdAt,
        updatedAt: project.updatedAt,
        deletedAt: project.deletedAt,
        textModelCode: project.textModelCode,
        ttsModelCode: project.ttsModelCode,
        ownerEmail: project.workspace.owner.email,
        ownerName: project.workspace.owner.displayName,
        workspaceName: project.workspace.name,
        articleTitle: project.articleSource?.title ?? null,
        articleUrl: project.articleSource?.url ?? null,
        articleCharCount: project.articleSource?.contentText?.length ?? 0,
      },
      stats: {
        shots: project.shots.length,
        confirmedShots: project.shots.filter((shot) => shot.confirmed).length,
        scripts: project.scripts.length,
        audios: project.audios.length,
        tasks: tasks.length,
        failedTasks,
        assets: assets.length,
      },
      shots: project.shots.map((shot) => {
        const spec = (shot.spec ?? {}) as Record<string, unknown>;
        return {
          id: shot.id,
          ordinal: shot.ordinal,
          scriptText: shot.scriptText,
          startMs: shot.startMs,
          endMs: shot.endMs,
          confirmed: shot.confirmed,
          skillCode: typeof spec.skillCode === 'string' ? spec.skillCode : null,
          sourceReference: shot.sourceReference,
        };
      }),
      scripts: project.scripts.map((script) => ({
        id: script.id,
        version: script.version,
        mode: script.mode,
        preview: JSON.stringify(script.content).slice(0, 600),
        createdAt: script.createdAt,
      })),
      audios: await Promise.all(project.audios.map(withUrl)),
      tasks,
      assets: await Promise.all(assets.map(withUrl)),
    };
  }

  // ---------------------------------------------------------------------------
  // OSS 文件管理
  // ---------------------------------------------------------------------------
  private async isObjectReferenced(objectKey: string): Promise<string[]> {
    const references: string[] = [];
    const [asset, audio, configs] = await Promise.all([
      this.prisma.asset.findFirst({ where: { objectKey }, select: { id: true } }),
      this.prisma.audioTrack.findFirst({ where: { objectKey }, select: { id: true } }),
      this.prisma.configSetting.findMany({
        where: { key: { in: ['skills.demos', 'site.home_videos'] } },
        select: { key: true, value: true },
      }),
    ]);
    if (asset) references.push(`素材库资产 ${asset.id}`);
    if (audio) references.push(`音频轨 ${audio.id}`);
    for (const config of configs) {
      if (JSON.stringify(config.value).includes(objectKey)) references.push(`站点配置 ${config.key}`);
    }
    return references;
  }

  async listOssObjects(prefix = '', marker = '', maxKeys = 50) {
    const list = await this.storage.listObjects(prefix, marker, maxKeys);
    const objects = await Promise.all(list.objects.map(async (item) => ({
      ...item,
      url: await this.storage.createDownloadUrl(item.name).catch(() => null),
      references: await this.isObjectReferenced(item.name),
    })));
    return { ...list, objects };
  }

  async deleteOssObject(objectKey: string, actor?: AuthUser) {
    const references = await this.isObjectReferenced(objectKey);
    if (references.length > 0) {
      conflict(`该对象仍被引用（${references.join('、')}），不能删除`);
    }
    await this.storage.removeObject(objectKey);
    await this.writeAudit(actor, 'OSS_OBJECT_DELETED', 'OssObject', objectKey, { objectKey }, { deleted: true });
    return { ok: true };
  }
}
