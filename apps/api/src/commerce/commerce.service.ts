import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import {
  BillingPeriod,
  CreditBatchType,
  LedgerEntryType,
  OrderStatus,
  PaymentProvider,
  PlanStatus,
  Prisma,
  SubscriptionStatus,
} from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { CreditsService } from '../credits/credits.service';
import { AuditService } from '../common/audit.service';
import { AppError, ErrorCode } from '../common/errors';

import { PERIOD_MONTHS, addMonthsClamped, daysBetween, upgradePriceDiff, upgradeCreditBonus } from './commerce.logic';

export interface QuoteResult {
  quoteToken: string;
  planId: string;
  planName: string;
  tierId: string;
  monthlyCredits: number;
  period: BillingPeriod;
  amountCny: number;
  months: number;
  quoteExpiresAt: string;
}

@Injectable()
export class CommerceService {
  private readonly logger = new Logger(CommerceService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly credits: CreditsService,
    private readonly audit: AuditService,
    private readonly config: ConfigService,
  ) {}

  private secret(): string {
    return this.config.get<string>('paymentWebhookSecret') ?? 'sandbox-dev-webhook-secret';
  }

  private sign(payload: string): string {
    return createHmac('sha256', this.secret()).update(payload).digest('hex');
  }

  private buildQuote(data: Omit<QuoteResult, 'quoteToken'>): string {
    const body = Buffer.from(JSON.stringify(data)).toString('base64url');
    return `${body}.${this.sign(body)}`;
  }

  private parseQuote(token: string): Omit<QuoteResult, 'quoteToken'> {
    const [body, sig] = token.split('.');
    if (!body || !sig) throw new AppError(ErrorCode.INVALID_INPUT, '报价凭证格式不正确', 400);
    const expected = this.sign(body);
    const a = Buffer.from(expected);
    const b = Buffer.from(sig);
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      throw new AppError(ErrorCode.INVALID_INPUT, '报价凭证校验失败', 400);
    }
    let data: Omit<QuoteResult, 'quoteToken'>;
    try {
      data = JSON.parse(Buffer.from(body, 'base64url').toString('utf-8'));
    } catch {
      throw new AppError(ErrorCode.INVALID_INPUT, '报价凭证内容无效', 400);
    }
    if (new Date(data.quoteExpiresAt).getTime() <= Date.now()) {
      throw new AppError(ErrorCode.CONFLICT, '报价已过期，请重新选择', 409);
    }
    return data;
  }

  /** 生成订阅报价（5 分钟有效），不写库。 */
  async quote(tierId: string, period: BillingPeriod): Promise<QuoteResult> {
    const tier = await this.prisma.planCreditTier.findUnique({
      where: { id: tierId },
      include: { plan: true, prices: true },
    });
    if (!tier || tier.plan.status !== PlanStatus.PUBLISHED) {
      throw new AppError(ErrorCode.NOT_FOUND, '套餐档位不存在或已停售', 404);
    }
    const price = tier.prices.find((p) => p.period === period);
    if (!price) {
      throw new AppError(ErrorCode.CONFLICT, '该账期未配置价格，无法购买', 409);
    }
    const data: Omit<QuoteResult, 'quoteToken'> = {
      planId: tier.planId,
      planName: tier.plan.name,
      tierId: tier.id,
      monthlyCredits: tier.monthlyCredits,
      period,
      amountCny: price.amountCny,
      months: PERIOD_MONTHS[period],
      quoteExpiresAt: new Date(Date.now() + 5 * 60 * 1000).toISOString(),
    };
    return { ...data, quoteToken: this.buildQuote(data) };
  }

  /** 当前有效订阅。 */
  async currentSubscription(workspaceId: string) {
    return this.prisma.subscription.findFirst({
      where: {
        workspaceId,
        status: SubscriptionStatus.ACTIVE,
        expiresAt: { gt: new Date() },
      },
      include: {
        plan: true,
        creditTier: true,
        grants: { orderBy: { monthIndex: 'asc' } },
        orders: { orderBy: { createdAt: 'desc' }, take: 20 },
      },
      orderBy: { expiresAt: 'desc' },
    });
  }

  /** 创建订单（订阅 / 续费 / 积分包）。价格始终由服务端报价凭证决定。 */
  async createOrder(params: {
    workspaceId: string;
    actorId: string;
    kind: 'SUBSCRIPTION' | 'RENEWAL' | 'CREDIT_PACK' | 'UPGRADE';
    provider: PaymentProvider;
    quoteToken?: string;
    creditPackId?: string;
    targetTierId?: string;
  }) {
    const { workspaceId, kind, provider } = params;
    let snapshot: Prisma.JsonObject;

    if (kind === 'CREDIT_PACK') {
      const sub = await this.currentSubscription(workspaceId);
      if (!sub) {
        throw new AppError(ErrorCode.INVALID_STATE, '需要先开通有效套餐才能加购积分包', 409);
      }
      const pack = await this.prisma.creditPack.findUnique({ where: { id: params.creditPackId ?? '' } });
      if (!pack || pack.status !== 'ENABLED') {
        throw new AppError(ErrorCode.NOT_FOUND, '积分包不存在或已停售', 404);
      }
      snapshot = {
        kind,
        creditPackId: pack.id,
        creditPackCode: pack.code,
        credits: pack.credits,
        amountCny: pack.priceCny,
        subscriptionId: sub.id,
        subscriptionExpiresAt: sub.expiresAt.toISOString(),
      };
      const order = await this.prisma.order.create({
        data: {
          orderNo: this.orderNo(),
          workspaceId,
          kind,
          creditPackId: pack.id,
          amountCny: pack.priceCny,
          provider,
          priceSnapshot: snapshot,
          expiresAt: new Date(Date.now() + 24 * 3600 * 1000),
        },
      });
      await this.audit.record({
        actorId: params.actorId,
        action: 'ORDER_CREATED',
        targetType: 'Order',
        targetId: order.id,
        after: { kind, amountCny: pack.priceCny, provider },
      });
      return this.presentOrder(order);
    }

    const quote = this.parseQuote(params.quoteToken ?? '');

    if (kind === 'UPGRADE') {
      const sub = await this.currentSubscription(workspaceId);
      if (!sub) throw new AppError(ErrorCode.INVALID_STATE, '没有可升级的有效订阅', 409);
      const target = await this.prisma.planCreditTier.findUnique({
        where: { id: params.targetTierId ?? quote.tierId },
        include: { plan: true, prices: true },
      });
      if (!target || target.plan.status !== PlanStatus.PUBLISHED) {
        throw new AppError(ErrorCode.NOT_FOUND, '目标套餐档位不存在', 404);
      }
      const targetPrice = target.prices.find((p) => p.period === sub.period)?.amountCny;
      const currentPrice = await this.priceFor(sub.creditTierVersionId, sub.period);
      const higher =
        target.monthlyCredits > sub.monthlyCredits &&
        targetPrice !== undefined &&
        currentPrice !== undefined &&
        targetPrice > currentPrice;
      if (!higher) {
        throw new AppError(ErrorCode.CONFLICT, '只允许升级到积分更多且同账期价格更高的档位', 409);
      }
      const periodStart = sub.startedAt;
      const periodEnd = addMonthsClamped(periodStart, PERIOD_MONTHS[sub.period]);
      const totalDays = Math.max(1, daysBetween(periodStart, periodEnd));
      const remainingDays = Math.max(0, daysBetween(new Date(), periodEnd));
      const diffCny = upgradePriceDiff({ targetPriceCnyFen: targetPrice, currentPriceCnyFen: currentPrice, remainingDays, totalDays });
      const monthEnd = addMonthsClamped(periodStart, 1);
      const monthTotalDays = Math.max(1, daysBetween(periodStart, monthEnd));
      const monthRemaining = Math.max(0, daysBetween(new Date(), monthEnd));
      const bonusCredits = upgradeCreditBonus({ targetMonthlyCredits: target.monthlyCredits, currentMonthlyCredits: sub.monthlyCredits, remainingDays: monthRemaining, monthTotalDays });
      snapshot = {
        kind,
        subscriptionId: sub.id,
        fromPlanId: sub.planVersionId,
        fromTierId: sub.creditTierVersionId,
        toPlanId: target.planId,
        toTierId: target.id,
        period: sub.period,
        periodStart: periodStart.toISOString(),
        periodEnd: periodEnd.toISOString(),
        remainingDays,
        totalDays,
        basePriceDiffCny: targetPrice - currentPrice,
        amountCny: diffCny,
        bonusCredits,
        currentMonthlyCredits: sub.monthlyCredits,
        targetMonthlyCredits: target.monthlyCredits,
      };
      if (diffCny <= 0) throw new AppError(ErrorCode.CONFLICT, '当前时点无需补差', 409);
      const order = await this.prisma.order.create({
        data: {
          orderNo: this.orderNo(),
          workspaceId,
          kind,
          amountCny: diffCny,
          provider,
          subscriptionId: sub.id,
          planVersionId: target.planId,
          tierVersionId: target.id,
          period: sub.period,
          priceSnapshot: snapshot,
          expiresAt: new Date(Date.now() + 24 * 3600 * 1000),
        },
      });
      await this.audit.record({
        actorId: params.actorId,
        action: 'UPGRADE_ORDER_CREATED',
        targetType: 'Order',
        targetId: order.id,
        after: snapshot,
      });
      return this.presentOrder(order);
    }

    // SUBSCRIPTION / RENEWAL
    const existing = await this.currentSubscription(workspaceId);
    const isRenewal = kind === 'RENEWAL' || Boolean(existing);
    snapshot = {
      kind: isRenewal ? 'RENEWAL' : 'SUBSCRIPTION',
      planId: quote.planId,
      planName: quote.planName,
      tierId: quote.tierId,
      monthlyCredits: quote.monthlyCredits,
      period: quote.period,
      months: quote.months,
      amountCny: quote.amountCny,
      startsAt: isRenewal && existing ? existing.expiresAt.toISOString() : new Date().toISOString(),
    };
    const order = await this.prisma.order.create({
      data: {
        orderNo: this.orderNo(),
        workspaceId,
        kind: isRenewal ? 'RENEWAL' : 'SUBSCRIPTION',
        planVersionId: quote.planId,
        tierVersionId: quote.tierId,
        period: quote.period,
        amountCny: quote.amountCny,
        provider,
        priceSnapshot: snapshot,
        expiresAt: new Date(Date.now() + 24 * 3600 * 1000),
      },
    });
    await this.audit.record({
      actorId: params.actorId,
      action: 'ORDER_CREATED',
      targetType: 'Order',
      targetId: order.id,
      after: { kind: snapshot.kind, amountCny: quote.amountCny, provider },
    });
    return this.presentOrder(order);
  }

  private async priceFor(tierId: string, period: BillingPeriod): Promise<number | undefined> {
    const price = await this.prisma.planPrice.findUnique({
      where: { tierId_period: { tierId, period } },
    });
    return price?.amountCny;
  }

  private orderNo(): string {
    const now = new Date();
    const date = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}`;
    return `MV${date}${randomUUID().replace(/-/g, '').slice(0, 12).toUpperCase()}`;
  }

  private presentOrder(order: {
    id: string;
    orderNo: string;
    kind: string;
    amountCny: number;
    currency: string;
    provider: PaymentProvider;
    status: OrderStatus;
    priceSnapshot: Prisma.JsonValue;
    expiresAt: Date;
    paidAt: Date | null;
    createdAt: Date;
    transferNote: string | null;
    reviewNote: string | null;
  }) {
    return {
      id: order.id,
      orderNo: order.orderNo,
      kind: order.kind,
      amountCny: order.amountCny,
      currency: order.currency,
      provider: order.provider,
      status: order.status,
      snapshot: order.priceSnapshot,
      expiresAt: order.expiresAt.toISOString(),
      paidAt: order.paidAt?.toISOString() ?? null,
      createdAt: order.createdAt.toISOString(),
      transferNote: order.transferNote,
      reviewNote: order.reviewNote,
      isSandbox: true, // 当前未接入真实商户凭证，所有订单均为明确标识的沙箱订单
    };
  }

  async listOrders(workspaceId: string, page = 1, pageSize = 20, status?: OrderStatus) {
    const [items, total] = await Promise.all([
      this.prisma.order.findMany({
        where: { workspaceId, ...(status ? { status } : {}) },
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.order.count({ where: { workspaceId, ...(status ? { status } : {}) } }),
    ]);
    return { items: items.map((o) => this.presentOrder(o)), total, page, pageSize };
  }

  async getOrder(workspaceId: string, orderId: string) {
    const order = await this.prisma.order.findFirst({ where: { id: orderId, workspaceId } });
    if (!order) throw new AppError(ErrorCode.NOT_FOUND, '订单不存在', 404);
    return this.presentOrder(order);
  }

  /** 用户声明已线下转账：只进入待人工核账，不改变支付状态。 */
  async declareTransfer(workspaceId: string, orderId: string, note: string, receiptKey?: string) {
    const order = await this.prisma.order.findFirst({ where: { id: orderId, workspaceId } });
    if (!order) throw new AppError(ErrorCode.NOT_FOUND, '订单不存在', 404);
    if (order.provider !== PaymentProvider.OFFLINE_TRANSFER) {
      throw new AppError(ErrorCode.INVALID_STATE, '仅线下转账订单可提交转账声明', 409);
    }
    if (order.status !== OrderStatus.PENDING_PAYMENT) {
      throw new AppError(ErrorCode.CONFLICT, '当前订单状态不接受转账声明', 409);
    }
    if (order.expiresAt.getTime() <= Date.now()) {
      throw new AppError(ErrorCode.CONFLICT, '订单已过期', 409);
    }
    const updated = await this.prisma.order.update({
      where: { id: order.id },
      data: {
        status: OrderStatus.PENDING_MANUAL_REVIEW,
        transferNote: note.slice(0, 500),
        transferReceiptKey: receiptKey,
      },
    });
    return this.presentOrder(updated);
  }

  /**
   * 沙箱支付：未配置真实商户凭证时用于验收，明确标识，绝不伪装成真实收款。
   * 走与线上回调完全相同的履约路径。
   */
  async sandboxPay(workspaceId: string, orderId: string, actorId: string) {
    const order = await this.prisma.order.findFirst({ where: { id: orderId, workspaceId } });
    if (!order) throw new AppError(ErrorCode.NOT_FOUND, '订单不存在', 404);
    if (order.expiresAt.getTime() <= Date.now() && order.status === OrderStatus.PENDING_PAYMENT) {
      throw new AppError(ErrorCode.CONFLICT, '订单已过期', 409);
    }
    if (order.status !== OrderStatus.PENDING_PAYMENT && order.status !== OrderStatus.PENDING_MANUAL_REVIEW) {
      throw new AppError(ErrorCode.CONFLICT, '当前订单状态无法支付', 409);
    }
    const txnId = `SANDBOX-${order.orderNo}`;
    const updated = await this.prisma.order.update({
      where: { id: order.id },
      data: {
        status: OrderStatus.PAID,
        paidAt: new Date(),
        providerTransactionId: txnId,
        reviewNote: '沙箱支付（未接入真实收款渠道，仅用于功能验收）',
        reviewedBy: actorId,
        reviewedAt: new Date(),
      },
    });
    await this.fulfillOrder(order.id, `sandbox-pay:${actorId}`);
    return this.presentOrder(updated);
  }

  /** 支付回调验签入口。沙箱环境使用 HMAC-SHA256；生产接入渠道 SDK 后替换验签实现。 */
  async handlePaymentWebhook(provider: PaymentProvider, payload: {
    orderNo?: string;
    amountCny?: number;
    transactionId?: string;
    signature?: string;
    event?: string;
  }) {
    if (provider === PaymentProvider.OFFLINE_TRANSFER) {
      throw new AppError(ErrorCode.INVALID_INPUT, '线下转账没有线上回调', 400);
    }
    const { orderNo, amountCny, transactionId, signature } = payload;
    if (!orderNo || amountCny === undefined || !transactionId || !signature) {
      throw new AppError(ErrorCode.INVALID_INPUT, '回调参数不完整', 400);
    }
    const expected = this.sign(`${orderNo}.${amountCny}.${transactionId}`);
    const a = Buffer.from(expected);
    const b = Buffer.from(signature);
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      throw new AppError(ErrorCode.FORBIDDEN, '回调验签失败', 403);
    }
    const order = await this.prisma.order.findUnique({ where: { orderNo } });
    if (!order) throw new AppError(ErrorCode.NOT_FOUND, '订单不存在', 404);
    if (order.provider !== provider) throw new AppError(ErrorCode.INVALID_INPUT, '支付渠道不匹配', 400);
    if (order.amountCny !== amountCny) throw new AppError(ErrorCode.INVALID_INPUT, '回调金额与订单不符', 400);
    // 幂等：同一交易号已成功入账直接返回
    if (order.status === OrderStatus.PAID && order.providerTransactionId === transactionId) {
      return { received: true, idempotent: true };
    }
    if (order.expiresAt.getTime() <= Date.now() && order.status === OrderStatus.PENDING_PAYMENT) {
      throw new AppError(ErrorCode.CONFLICT, '订单已过期', 409);
    }
    await this.prisma.order.update({
      where: { id: order.id },
      data: { status: OrderStatus.PAID, paidAt: new Date(), providerTransactionId: transactionId },
    });
    await this.fulfillOrder(order.id, `webhook:${provider}:${transactionId}`);
    return { received: true, idempotent: false };
  }

  /** 订单履约：订阅激活/续费/升级 + 积分入账。全事务 + 唯一 grantKey 保证幂等。 */
  async fulfillOrder(orderId: string, reference: string): Promise<void> {
    const result = await this.prisma.$transaction(async (tx) => {
      const order = await tx.order.findUnique({ where: { id: orderId } });
      if (!order || order.status !== OrderStatus.PAID) return { skipped: true };
      const already = await tx.creditLedgerEntry.findFirst({
        where: { orderId, reference: `fulfill:${orderId}` },
      });
      if (already) return { skipped: true };

      const snapshot = order.priceSnapshot as Record<string, unknown>;
      const kind = String(snapshot.kind ?? order.kind);
      let subscriptionId = order.subscriptionId ?? undefined;

      if (kind === 'SUBSCRIPTION' || kind === 'RENEWAL') {
        const tierId = String(snapshot.tierId);
        const monthlyCredits = Number(snapshot.monthlyCredits);
        const months = Number(snapshot.months);
        const startsAt = new Date(String(snapshot.startsAt));
        const endsAt = addMonthsClamped(startsAt, months);
        let sub;
        if (kind === 'RENEWAL' && subscriptionId) {
          sub = await tx.subscription.update({
            where: { id: subscriptionId },
            data: { expiresAt: endsAt, status: SubscriptionStatus.ACTIVE, version: { increment: 1 } },
          });
        } else {
          sub = await tx.subscription.create({
            data: {
              workspaceId: order.workspaceId,
              planVersionId: String(snapshot.planId),
              creditTierVersionId: tierId,
              period: order.period ?? BillingPeriod.MONTHLY,
              monthlyCredits,
              status: SubscriptionStatus.ACTIVE,
              startedAt: startsAt,
              expiresAt: endsAt,
              nextGrantAt: startsAt.getTime() <= Date.now() ? addMonthsClamped(startsAt, 1) : startsAt,
            },
          });
          subscriptionId = sub.id;
          await tx.order.update({ where: { id: order.id }, data: { subscriptionId: sub.id } });
        }
        // 首月积分：订阅已开始才立即发放，否则由月度任务在开始日发放
        if (startsAt.getTime() <= Date.now()) {
          const monthEnd = addMonthsClamped(sub.startedAt, 1);
          await this.grantMonthlyTx(
            tx,
            order.workspaceId,
            sub.id,
            1,
            monthlyCredits,
            monthEnd > sub.expiresAt ? sub.expiresAt : monthEnd,
            `fulfill:${orderId}`,
            order.id,
          );
        }
      } else if (kind === 'CREDIT_PACK') {
        const subId = String(snapshot.subscriptionId);
        const sub = await tx.subscription.findUnique({ where: { id: subId } });
        if (!sub || sub.status !== SubscriptionStatus.ACTIVE || sub.expiresAt.getTime() <= Date.now()) {
          // 套餐已到期：不发放，转对账异常等待退款
          await tx.order.update({ where: { id: order.id }, data: { status: OrderStatus.RECONCILE_ERROR } });
          return { skipped: true, reconcile: true };
        }
        await tx.creditBatch.create({
          data: {
            workspaceId: order.workspaceId,
            subscriptionId: sub.id,
            type: CreditBatchType.CREDIT_PACK,
            totalCredits: Number(snapshot.credits),
            remainingCredits: Number(snapshot.credits),
            expiresAt: sub.expiresAt,
            sourceOrderId: order.id,
            grantKey: `fulfill:${orderId}`,
          },
        });
        const agg = await tx.creditLedgerEntry.aggregate({ where: { workspaceId: order.workspaceId }, _sum: { amount: true } });
        await tx.creditLedgerEntry.create({
          data: {
            workspaceId: order.workspaceId,
            type: LedgerEntryType.GRANT,
            amount: Number(snapshot.credits),
            balanceAfter: (agg._sum.amount ?? 0) + Number(snapshot.credits),
            orderId: order.id,
            reference: `fulfill:${orderId}`,
            reason: '积分包入账',
          },
        });
      } else if (kind === 'UPGRADE') {
        const subId = String(snapshot.subscriptionId);
        const sub = await tx.subscription.findUnique({ where: { id: subId } });
        if (!sub || sub.status !== SubscriptionStatus.ACTIVE) {
          await tx.order.update({ where: { id: order.id }, data: { status: OrderStatus.RECONCILE_ERROR } });
          return { skipped: true, reconcile: true };
        }
        await tx.subscription.update({
          where: { id: subId },
          data: {
            planVersionId: String(snapshot.toPlanId),
            creditTierVersionId: String(snapshot.toTierId),
            monthlyCredits: Number(snapshot.targetMonthlyCredits),
            version: { increment: 1 },
          },
        });
        const bonus = Number(snapshot.bonusCredits ?? 0);
        if (bonus > 0) {
          const monthEnd = addMonthsClamped(sub.startedAt, 1);
          await this.grantMonthlyTx(
            tx,
            order.workspaceId,
            sub.id,
            900000 + (await tx.subscriptionGrant.count({ where: { subscriptionId: sub.id } })),
            bonus,
            monthEnd > sub.expiresAt ? sub.expiresAt : monthEnd,
            `fulfill:${orderId}`,
            order.id,
          );
        }
      }

      const agg = await tx.creditLedgerEntry.aggregate({ where: { workspaceId: order.workspaceId }, _sum: { amount: true } });
      await tx.creditLedgerEntry.create({
        data: {
          workspaceId: order.workspaceId,
          type: LedgerEntryType.MANUAL_ADJUST,
          amount: 0,
          balanceAfter: agg._sum.amount ?? 0,
          orderId: order.id,
          reference: `fulfill:${orderId}`,
          reason: `订单履约 ${kind}`,
        },
      });
      return { skipped: false, subscriptionId };
    });
    if (!result.skipped) {
      await this.audit.record({
        action: 'ORDER_FULFILLED',
        targetType: 'Order',
        targetId: orderId,
        reason: reference,
      });
    }
  }

  /** 事务内幂等发放月度积分（依赖 SubscriptionGrant 唯一键）。 */
  private async grantMonthlyTx(
    tx: Prisma.TransactionClient,
    workspaceId: string,
    subscriptionId: string,
    monthIndex: number,
    credits: number,
    expiresAt: Date,
    grantKey: string,
    orderId?: string,
  ): Promise<void> {
    const existing = await tx.subscriptionGrant.findUnique({
      where: { subscriptionId_monthIndex: { subscriptionId, monthIndex } },
    });
    if (existing) return;
    const batch = await tx.creditBatch.create({
      data: {
        workspaceId,
        subscriptionId,
        type: CreditBatchType.SUBSCRIPTION_MONTHLY,
        totalCredits: credits,
        remainingCredits: credits,
        expiresAt,
        monthKey: `${subscriptionId}:${monthIndex}`,
        sourceOrderId: orderId,
        grantKey,
      },
    });
    await tx.subscriptionGrant.create({
      data: { subscriptionId, monthIndex, credits, batchId: batch.id, expiresAt },
    });
    const agg = await tx.creditLedgerEntry.aggregate({ where: { workspaceId }, _sum: { amount: true } });
    await tx.creditLedgerEntry.create({
      data: {
        workspaceId,
        batchId: batch.id,
        type: LedgerEntryType.GRANT,
        amount: credits,
        balanceAfter: (agg._sum.amount ?? 0) + credits,
        orderId,
        reference: grantKey,
        reason: `订阅第 ${monthIndex} 月积分发放`,
      },
    });
  }

  /** 管理端人工核账确认：只改订单状态并投递履约事件，履约由 Worker 完成。 */
  async confirmManualOrder(orderId: string, actorId: string, reviewNote: string) {
    const order = await this.prisma.order.findUnique({ where: { id: orderId } });
    if (!order) throw new AppError(ErrorCode.NOT_FOUND, '订单不存在', 404);
    if (order.status !== OrderStatus.PENDING_MANUAL_REVIEW) {
      throw new AppError(ErrorCode.CONFLICT, '订单不在待人工核账状态', 409);
    }
    const updated = await this.prisma.order.update({
      where: { id: orderId },
      data: {
        status: OrderStatus.PAID,
        paidAt: new Date(),
        reviewNote,
        reviewedBy: actorId,
        reviewedAt: new Date(),
      },
    });
    await this.prisma.outboxEvent.create({
      data: {
        aggregateType: 'Order',
        aggregateId: orderId,
        eventType: 'ORDER_FULFILL',
        payload: { orderId, reference: `manual:${actorId}` } as Prisma.InputJsonValue,
      },
    });
    return this.presentOrder(updated);
  }

  /** 订单退款后的积分冲回（供 Worker 消费 ORDER_REFUNDED 事件调用）。
   * 幂等：按 reference = refund:${orderId} 检查账本；订单状态已由管理端改为 REFUNDED。 */
  async reverseOrderCredits(orderId: string, reason: string): Promise<{ reversed: number }> {
    const order = await this.prisma.order.findUnique({ where: { id: orderId } });
    if (!order) return { reversed: 0 };
    const reference = `refund:${orderId}`;
    const existed = await this.prisma.creditLedgerEntry.findFirst({ where: { orderId, reference } });
    if (existed) return { reversed: 0 };
    let reversed = 0;
    await this.prisma.$transaction(async (tx) => {
      if (order.subscriptionId) {
        await tx.subscription.updateMany({
          where: { id: order.subscriptionId },
          data: { status: SubscriptionStatus.CANCELLED },
        });
        const batches = await tx.creditBatch.findMany({
          where: { subscriptionId: order.subscriptionId, remainingCredits: { gt: 0 } },
        });
        for (const batch of batches) {
          const amount = batch.remainingCredits;
          await tx.creditBatch.update({ where: { id: batch.id }, data: { remainingCredits: 0 } });
          const agg = await tx.creditLedgerEntry.aggregate({ where: { workspaceId: order.workspaceId }, _sum: { amount: true } });
          await tx.creditLedgerEntry.create({
            data: {
              workspaceId: order.workspaceId,
              batchId: batch.id,
              type: LedgerEntryType.REVERSE,
              amount: -amount,
              balanceAfter: (agg._sum.amount ?? 0) - amount,
              orderId,
              reference,
              reason: `退款冲回未使用积分 ${amount}：${reason}`,
            },
          });
          reversed += amount;
        }
      }
    });
    return { reversed };
  }

  /** 退款：终止订阅 + 冲回未使用积分，写反向账本，不留负余额。 */
  async refundOrder(orderId: string, actorId: string, reason: string) {
    const order = await this.prisma.order.findUnique({ where: { id: orderId } });
    if (!order || order.status !== OrderStatus.PAID) {
      throw new AppError(ErrorCode.CONFLICT, '仅已支付订单可退款', 409);
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.order.update({
        where: { id: order.id },
        data: { status: OrderStatus.REFUNDED, refundReason: reason, refundedAt: new Date() },
      });
      if (order.subscriptionId) {
        await tx.subscription.update({
          where: { id: order.subscriptionId },
          data: { status: SubscriptionStatus.CANCELLED },
        });
        const batches = await tx.creditBatch.findMany({
          where: { subscriptionId: order.subscriptionId, remainingCredits: { gt: 0 } },
        });
        for (const batch of batches) {
          const amount = batch.remainingCredits;
          await tx.creditBatch.update({ where: { id: batch.id }, data: { remainingCredits: 0 } });
          const agg = await tx.creditLedgerEntry.aggregate({ where: { workspaceId: order.workspaceId }, _sum: { amount: true } });
          await tx.creditLedgerEntry.create({
            data: {
              workspaceId: order.workspaceId,
              batchId: batch.id,
              type: LedgerEntryType.REVERSE,
              amount: -amount,
              balanceAfter: (agg._sum.amount ?? 0) - amount,
              orderId: order.id,
              reference: `refund:${order.id}:${batch.id}`,
              reason: `退款冲回未使用积分 ${amount}：${reason}`,
            },
          });
        }
      }
    });
    await this.audit.record({
      actorId,
      action: 'ORDER_REFUNDED',
      targetType: 'Order',
      targetId: orderId,
      reason,
    });
    return { ok: true };
  }

  /** 月度维护：发放到期订阅月积分、积分到期清零、超时订单关闭。由 Worker 定时调用。 */
  async runMaintenance(now = new Date()): Promise<{
    grants: number;
    expiredBatches: number;
    expiredOrders: number;
  }> {
    const due = await this.prisma.subscription.findMany({
      where: {
        status: SubscriptionStatus.ACTIVE,
        nextGrantAt: { lte: now },
        expiresAt: { gt: now },
      },
    });
    let grants = 0;
    for (const sub of due) {
      const monthIndex = (await this.prisma.subscriptionGrant.count({ where: { subscriptionId: sub.id } })) + 1;
      const monthEnd = addMonthsClamped(sub.startedAt, monthIndex);
      const nextGrantAt = monthEnd > sub.expiresAt ? sub.expiresAt : monthEnd;
      const result = await this.prisma.$transaction(async (tx) => {
        const existing = await tx.subscriptionGrant.findUnique({
          where: { subscriptionId_monthIndex: { subscriptionId: sub.id, monthIndex } },
        });
        if (existing) return false;
        const lastOrder = await tx.order.findFirst({
          where: { subscriptionId: sub.id, status: OrderStatus.PAID },
          orderBy: { paidAt: 'desc' },
        });
        await this.grantMonthlyTx(
          tx,
          sub.workspaceId,
          sub.id,
          monthIndex,
          sub.monthlyCredits,
          nextGrantAt,
          `monthly:${sub.id}:${monthIndex}`,
          lastOrder?.id,
        );
        await tx.subscription.update({
          where: { id: sub.id },
          data: { nextGrantAt: monthIndex >= PERIOD_MONTHS[sub.period] ? sub.expiresAt : nextGrantAt },
        });
        return true;
      });
      if (result) grants += 1;
    }

    const workspaces = await this.prisma.workspace.findMany({ select: { id: true } });
    let expiredBatches = 0;
    for (const ws of workspaces) {
      expiredBatches += await this.credits.expireBatches(ws.id, now);
    }
    const expired = await this.prisma.order.updateMany({
      where: {
        status: { in: [OrderStatus.PENDING_PAYMENT, OrderStatus.PENDING_MANUAL_REVIEW] },
        expiresAt: { lte: now },
      },
      data: { status: OrderStatus.EXPIRED },
    });
    return { grants, expiredBatches, expiredOrders: expired.count };
  }
}
