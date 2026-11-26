import { CreditBatchType } from '@prisma/client';

export interface AllocatableBatch {
  id: string;
  type: CreditBatchType;
  remainingCredits: number;
  expiresAt: Date;
  monthKey: string | null;
}

export interface Allocation {
  batchId: string;
  amount: number;
}

/**
 * FEFO 分配：先到期先扣；同到期日先扣套餐月度积分，后扣积分包。
 * 纯函数，便于单测。不修改传入批次。
 */
export function allocateFefo(batches: AllocatableBatch[], amount: number): Allocation[] {
  if (amount <= 0) {
    return [];
  }
  const sorted = [...batches]
    .filter((b) => b.remainingCredits > 0 && b.expiresAt.getTime() > Date.now())
    .sort((a, b) => {
      const byExpiry = a.expiresAt.getTime() - b.expiresAt.getTime();
      if (byExpiry !== 0) {
        return byExpiry;
      }
      const rank = (t: CreditBatchType) => (t === CreditBatchType.SUBSCRIPTION_MONTHLY ? 0 : 1);
      return rank(a.type) - rank(b.type);
    });

  let remaining = amount;
  const allocations: Allocation[] = [];
  for (const batch of sorted) {
    if (remaining <= 0) break;
    const take = Math.min(batch.remainingCredits, remaining);
    if (take > 0) {
      allocations.push({ batchId: batch.id, amount: take });
      remaining -= take;
    }
  }
  if (remaining > 0) {
    throw new Error(`INSUFFICIENT_CREDITS: short by ${remaining}`);
  }
  return allocations;
}

/**
 * 账本一致性规则：账本金额汇总必须等于所有未过期批次的剩余积分之和。
 * GRANT/RELEASE 为正、RESERVE/EXPIRE/REVERSE 为负、SETTLE/MANUAL_ADJUST 为 0。
 */
export function ledgerShouldEqualBatches(
  ledgerAmounts: number[],
  activeBatchRemaining: number[],
): { consistent: boolean; ledgerBalance: number; batchBalance: number } {
  const ledgerBalance = ledgerAmounts.reduce((sum, n) => sum + n, 0);
  const batchBalance = activeBatchRemaining.reduce((sum, n) => sum + n, 0);
  return { consistent: ledgerBalance === batchBalance, ledgerBalance, batchBalance };
}
export function totalAvailable(batches: AllocatableBatch[]): number {
  return batches
    .filter((b) => b.expiresAt.getTime() > Date.now())
    .reduce((sum, b) => sum + Math.max(0, b.remainingCredits), 0);
}
