import { Injectable } from '@nestjs/common';
import { CreditBatchType, LedgerEntryType, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AppError, ErrorCode } from '../common/errors';
import { AllocatableBatch, allocateFefo, totalAvailable } from './credits.logic';

export interface ReserveParams {
  workspaceId: string;
  taskId: string;
  amount: number;
  reason: string;
  reference?: string;
}

export interface SettleParams {
  taskId: string;
  actualAmount: number;
  reason?: string;
}

@Injectable()
export class CreditsService {
  constructor(private readonly prisma: PrismaService) {}

  /** 查询工作区可用积分（未过期批次剩余之和）。 */
  async available(workspaceId: string): Promise<number> {
    const batches = await this.prisma.creditBatch.findMany({
      where: { workspaceId, expiresAt: { gt: new Date() }, remainingCredits: { gt: 0 } },
      select: { id: true, type: true, remainingCredits: true, expiresAt: true, monthKey: true },
    });
    return totalAvailable(batches as AllocatableBatch[]);
  }

  /**
   * 原子预占积分：在一个事务内锁批次、按 FEFO 扣减 remaining、写 RESERVE 账本、
   * 更新任务 creditsReserved。重复调用（同 taskId 已预占）幂等返回。
   */
  async reserve(params: ReserveParams): Promise<{ reserved: number; balanceAfter: number }> {
    return this.prisma.$transaction(async (tx) => {
      const task = await tx.generationTask.findUnique({ where: { id: params.taskId } });
      if (!task) {
        throw new AppError(ErrorCode.NOT_FOUND, `Task ${params.taskId} not found`, 404);
      }
      if (task.creditsReserved > 0) {
        // 幂等：已经预占过，直接返回当前余额
        return { reserved: task.creditsReserved, balanceAfter: await this.balanceAfterTx(tx, params.workspaceId) };
      }

      const batches = await tx.creditBatch.findMany({
        where: { workspaceId: params.workspaceId, expiresAt: { gt: new Date() }, remainingCredits: { gt: 0 } },
        select: { id: true, type: true, remainingCredits: true, expiresAt: true, monthKey: true },
      });
      let allocations: ReturnType<typeof allocateFefo>;
      try {
        allocations = allocateFefo(batches as AllocatableBatch[], params.amount);
      } catch {
        throw new AppError(ErrorCode.INSUFFICIENT_CREDITS, 'Insufficient credits', 402);
      }

      for (const allocation of allocations) {
        const updated = await tx.creditBatch.updateMany({
          where: { id: allocation.batchId, remainingCredits: { gte: allocation.amount } },
          data: { remainingCredits: { decrement: allocation.amount } },
        });
        if (updated.count !== 1) {
          throw new AppError(ErrorCode.CONFLICT, 'Credit batch changed concurrently', 409);
        }
      }

      const balanceAfter = await this.balanceAfterTx(tx, params.workspaceId);
      await tx.creditLedgerEntry.create({
        data: {
          workspaceId: params.workspaceId,
          batchId: allocations[0]?.batchId,
          type: LedgerEntryType.RESERVE,
          amount: -params.amount,
          balanceAfter,
          taskId: params.taskId,
          reference: params.reference,
          reason: params.reason,
        },
      });
      await tx.generationTask.update({
        where: { id: params.taskId },
        data: { creditsReserved: params.amount },
      });
      return { reserved: params.amount, balanceAfter };
    });
  }

  /**
   * 结算：把预占转为实际消费。差额（预占 - 实际）通过 RELEASE 退回最早批次。
   * 幂等：creditsSettled > 0 时直接返回。
   */
  async settle(params: SettleParams): Promise<{ settled: number; refunded: number }> {
    return this.prisma.$transaction(async (tx) => {
      const task = await tx.generationTask.findUnique({ where: { id: params.taskId } });
      if (!task) {
        throw new AppError(ErrorCode.NOT_FOUND, `Task ${params.taskId} not found`, 404);
      }
      if (task.creditsSettled > 0) {
        return { settled: task.creditsSettled, refunded: task.creditsReserved - task.creditsSettled };
      }

      const actual = Math.max(0, Math.min(params.actualAmount, task.creditsReserved));
      const refund = task.creditsReserved - actual;

      if (refund > 0) {
        const batches = await tx.creditBatch.findMany({
          where: { workspaceId: task.workspaceId },
          orderBy: [{ expiresAt: 'asc' }, { type: 'asc' }],
          select: { id: true, type: true, remainingCredits: true, expiresAt: true, monthKey: true },
        });
        const returnTo = batches.find((b) => b.expiresAt.getTime() > Date.now()) ?? batches[0];
        if (returnTo) {
          await tx.creditBatch.update({
            where: { id: returnTo.id },
            data: { remainingCredits: { increment: refund } },
          });
        }
        const balanceAfter = await this.balanceAfterTx(tx, task.workspaceId);
        await tx.creditLedgerEntry.create({
          data: {
            workspaceId: task.workspaceId,
            batchId: returnTo?.id,
            type: LedgerEntryType.RELEASE,
            amount: refund,
            balanceAfter,
            taskId: task.id,
            reason: params.reason ?? '预占差额退回',
          },
        });
      }

      const balanceAfter = await this.balanceAfterTx(tx, task.workspaceId);
      await tx.creditLedgerEntry.create({
        data: {
          workspaceId: task.workspaceId,
          type: LedgerEntryType.SETTLE,
          amount: 0,
          balanceAfter,
          taskId: task.id,
          reason: params.reason ?? `实际消费 ${actual} 积分`,
        },
      });
      await tx.generationTask.update({
        where: { id: task.id },
        data: { creditsSettled: actual },
      });
      return { settled: actual, refunded: refund };
    });
  }

  /** 失败释放：平台故障全额退回预占。幂等：已结算或已释放则跳过。 */
  async release(taskId: string, reason: string): Promise<number> {
    return this.prisma.$transaction(async (tx) => {
      const task = await tx.generationTask.findUnique({ where: { id: taskId } });
      if (!task || task.creditsReserved <= 0 || task.creditsSettled > 0) {
        return 0;
      }
      const alreadyReleased = await tx.creditLedgerEntry.findFirst({
        where: { taskId, type: LedgerEntryType.RELEASE },
      });
      if (alreadyReleased) {
        return 0;
      }
      const amount = task.creditsReserved;
      const batches = await tx.creditBatch.findMany({
        where: { workspaceId: task.workspaceId },
        orderBy: [{ expiresAt: 'asc' }, { type: 'asc' }],
        select: { id: true, type: true, remainingCredits: true, expiresAt: true, monthKey: true },
      });
      const returnTo = batches[0];
      if (returnTo) {
        await tx.creditBatch.update({
          where: { id: returnTo.id },
          data: { remainingCredits: { increment: amount } },
        });
      }
      const balanceAfter = await this.balanceAfterTx(tx, task.workspaceId);
      await tx.creditLedgerEntry.create({
        data: {
          workspaceId: task.workspaceId,
          batchId: returnTo?.id,
          type: LedgerEntryType.RELEASE,
          amount,
          balanceAfter,
          taskId,
          reason,
        },
      });
      return amount;
    });
  }

  /** 发放积分批次（幂等：grantKey 唯一）。用于订阅月度发放、积分包、人工调整和退款冲正。 */
  async grant(params: {
    workspaceId: string;
    type: CreditBatchType;
    credits: number;
    expiresAt: Date;
    grantKey: string;
    subscriptionId?: string;
    monthKey?: string;
    orderId?: string;
    reason: string;
  }): Promise<{ batchId: string; granted: number }> {
    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.creditBatch.findUnique({ where: { grantKey: params.grantKey } });
      if (existing) {
        return { batchId: existing.id, granted: 0 };
      }
      const batch = await tx.creditBatch.create({
        data: {
          workspaceId: params.workspaceId,
          type: params.type,
          totalCredits: params.credits,
          remainingCredits: params.credits,
          expiresAt: params.expiresAt,
          monthKey: params.monthKey,
          sourceOrderId: params.orderId,
          grantKey: params.grantKey,
          subscriptionId: params.subscriptionId,
        },
      });
      const balanceAfter = await this.balanceAfterTx(tx, params.workspaceId);
      await tx.creditLedgerEntry.create({
        data: {
          workspaceId: params.workspaceId,
          batchId: batch.id,
          type: params.credits >= 0 ? LedgerEntryType.GRANT : LedgerEntryType.REVERSE,
          amount: params.credits,
          balanceAfter,
          orderId: params.orderId,
          reference: params.grantKey,
          reason: params.reason,
        },
      });
      return { batchId: batch.id, granted: params.credits };
    });
  }

  /** 到期清零：把过期且仍有余额的批次写成 EXPIRE 账本，剩余归零。幂等按批次 grantKey/id。 */
  async expireBatches(workspaceId: string, now = new Date()): Promise<number> {
    return this.prisma.$transaction(async (tx) => {
      const expired = await tx.creditBatch.findMany({
        where: { workspaceId, expiresAt: { lte: now }, remainingCredits: { gt: 0 } },
      });
      let total = 0;
      for (const batch of expired) {
        const remaining = batch.remainingCredits;
        await tx.creditBatch.update({ where: { id: batch.id }, data: { remainingCredits: 0 } });
        // 账本必须反映余额减少：EXPIRE 写负数，使账本汇总与批次余额保持一致
        await tx.creditLedgerEntry.create({
          data: {
            workspaceId,
            batchId: batch.id,
            type: LedgerEntryType.EXPIRE,
            amount: -remaining,
            balanceAfter: await this.balanceAfterTx(tx, workspaceId),
            reference: `expire:${batch.id}`,
            reason: `积分批次到期清零 ${remaining} 积分`,
          },
        });
        total += remaining;
      }
      return total;
    });
  }

  /** 对账单：账本汇总与批次余额是否一致。 */
  async reconcile(workspaceId: string): Promise<{ ledgerBalance: number; batchBalance: number; consistent: boolean }> {
    const agg = await this.prisma.creditLedgerEntry.aggregate({ where: { workspaceId }, _sum: { amount: true } });
    const ledgerBalance = agg._sum.amount ?? 0;
    const batches = await this.prisma.creditBatch.findMany({
      where: { workspaceId, expiresAt: { gt: new Date() } },
      select: { remainingCredits: true },
    });
    const batchBalance = batches.reduce((sum, b) => sum + b.remainingCredits, 0);
    return { ledgerBalance, batchBalance, consistent: ledgerBalance === batchBalance };
  }

  private async balanceAfterTx(tx: Prisma.TransactionClient, workspaceId: string): Promise<number> {
    const agg = await tx.creditLedgerEntry.aggregate({
      where: { workspaceId },
      _sum: { amount: true },
    });
    return agg._sum.amount ?? 0;
  }
}
