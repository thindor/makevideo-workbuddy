import { CreditBatchType } from '@prisma/client';
import { allocateFefo, ledgerShouldEqualBatches, totalAvailable } from './credits.logic';

const day = 24 * 60 * 60 * 1000;
const now = Date.now();

function batch(
  id: string,
  type: CreditBatchType,
  remainingCredits: number,
  expiresInDays: number,
) {
  return {
    id,
    type,
    remainingCredits,
    expiresAt: new Date(now + expiresInDays * day),
    monthKey: null,
  };
}

describe('allocateFefo', () => {
  it('先扣最早到期的批次', () => {
    const batches = [
      batch('later', CreditBatchType.CREDIT_PACK, 1000, 60),
      batch('sooner', CreditBatchType.SUBSCRIPTION_MONTHLY, 500, 5),
    ];
    expect(allocateFefo(batches, 300)).toEqual([{ batchId: 'sooner', amount: 300 }]);
  });

  it('同到期日先扣套餐月度积分，再扣积分包', () => {
    const batches = [
      batch('pack', CreditBatchType.CREDIT_PACK, 1000, 30),
      batch('sub', CreditBatchType.SUBSCRIPTION_MONTHLY, 1000, 30),
    ];
    expect(allocateFefo(batches, 1200)).toEqual([
      { batchId: 'sub', amount: 1000 },
      { batchId: 'pack', amount: 200 },
    ]);
  });

  it('跨多个批次拆分扣减', () => {
    const batches = [
      batch('b1', CreditBatchType.SUBSCRIPTION_MONTHLY, 100, 1),
      batch('b2', CreditBatchType.CREDIT_PACK, 200, 10),
      batch('b3', CreditBatchType.CREDIT_PACK, 500, 20),
    ];
    expect(allocateFefo(batches, 400)).toEqual([
      { batchId: 'b1', amount: 100 },
      { batchId: 'b2', amount: 200 },
      { batchId: 'b3', amount: 100 },
    ]);
  });

  it('忽略已过期与余额为 0 的批次', () => {
    const batches = [
      batch('expired', CreditBatchType.SUBSCRIPTION_MONTHLY, 1000, -1),
      batch('zero', CreditBatchType.CREDIT_PACK, 0, 3),
      batch('valid', CreditBatchType.CREDIT_PACK, 300, 3),
    ];
    expect(allocateFefo(batches, 100)).toEqual([{ batchId: 'valid', amount: 100 }]);
  });

  it('积分不足时抛错', () => {
    const batches = [batch('b1', CreditBatchType.CREDIT_PACK, 50, 3)];
    expect(() => allocateFefo(batches, 100)).toThrow(/INSUFFICIENT_CREDITS/);
  });

  it('不修改传入批次', () => {
    const batches = [batch('b1', CreditBatchType.CREDIT_PACK, 500, 3)];
    const snapshot = JSON.stringify(batches);
    allocateFefo(batches, 100);
    expect(JSON.stringify(batches)).toBe(snapshot);
  });
});

describe('totalAvailable', () => {
  it('只累加未过期批次的剩余积分', () => {
    const batches = [
      batch('expired', CreditBatchType.CREDIT_PACK, 1000, -1),
      batch('a', CreditBatchType.SUBSCRIPTION_MONTHLY, 300, 3),
      batch('b', CreditBatchType.CREDIT_PACK, 200, 30),
    ];
    expect(totalAvailable(batches)).toBe(500);
  });
});

describe('账本一致性（退款/到期冲正）', () => {
  it('发放与消费后账本等于批次余额', () => {
    // 发放 3000 试用 + 6000 套餐，消费 220
    const r = ledgerShouldEqualBatches([3000, 6000, -220], [3000, 5780]);
    expect(r.ledgerBalance).toBe(8780);
    expect(r.batchBalance).toBe(8780);
    expect(r.consistent).toBe(true);
  });

  it('退款冲回未使用积分后仍一致（REVERSE 为负）', () => {
    const r = ledgerShouldEqualBatches([3000, 6000, -6000], [3000]);
    expect(r.consistent).toBe(true);
    expect(r.ledgerBalance).toBe(3000);
  });

  it('到期清零后仍一致（EXPIRE 为负）', () => {
    const r = ledgerShouldEqualBatches([3000, 6000, -6000], [3000]);
    expect(r.consistent).toBe(true);
  });

  it('若冲正误写 0 会检测到不一致', () => {
    const r = ledgerShouldEqualBatches([3000, 6000, 0], [3000]);
    expect(r.consistent).toBe(false);
  });
});
