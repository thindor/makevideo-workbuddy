import {
  addMonthsClamped,
  daysBetween,
  subscriptionMonthEnd,
  upgradeCreditBonus,
  upgradePriceDiff,
} from './commerce.logic';

describe('订阅账期计算', () => {
  it('1月31日 +1 个月应为 2 月最后一日', () => {
    const result = addMonthsClamped(new Date('2026-01-31T00:00:00Z'), 1);
    expect(result.toISOString().slice(0, 10)).toBe('2026-02-28');
  });

  it('1月31日 +12 个月仍为次年 1 月 31 日', () => {
    const result = addMonthsClamped(new Date('2026-01-31T00:00:00Z'), 12);
    expect(result.toISOString().slice(0, 10)).toBe('2027-01-31');
  });

  it('闰年 2 月 29 日 +12 个月取 2 月 28 日', () => {
    const result = addMonthsClamped(new Date('2024-02-29T00:00:00Z'), 12);
    expect(result.toISOString().slice(0, 10)).toBe('2025-02-28');
  });

  it('订阅月末不超过订阅到期日', () => {
    const start = new Date('2026-01-15T00:00:00Z');
    const expires = new Date('2026-02-10T00:00:00Z');
    expect(subscriptionMonthEnd(start, 1, expires).toISOString().slice(0, 10)).toBe('2026-02-10');
  });

  it('自然日差向上取整', () => {
    expect(daysBetween(new Date('2026-01-01T00:00:00Z'), new Date('2026-01-11T12:00:00Z'))).toBe(11);
  });
});

describe('升级补差规则', () => {
  it('差价按剩余自然日占比四舍五入到分', () => {
    // 目标 9900 分，当前 5900 分，差 4000 分；账期 30 天，剩 15 天 => 2000 分
    expect(upgradePriceDiff({ targetPriceCnyFen: 9900, currentPriceCnyFen: 5900, remainingDays: 15, totalDays: 30 })).toBe(2000);
  });

  it('差价四舍五入', () => {
    // 100 分差 * 1/3 = 33.33 => 33 分
    expect(upgradePriceDiff({ targetPriceCnyFen: 100, currentPriceCnyFen: 0, remainingDays: 1, totalDays: 3 })).toBe(33);
  });

  it('剩余 0 天不补差', () => {
    expect(upgradePriceDiff({ targetPriceCnyFen: 9900, currentPriceCnyFen: 5900, remainingDays: 0, totalDays: 30 })).toBe(0);
  });

  it('积分补发按剩余日占比向上取整', () => {
    // 差 4000 积分，月 30 天，剩 15 天 => 2000
    expect(upgradeCreditBonus({ targetMonthlyCredits: 10000, currentMonthlyCredits: 6000, remainingDays: 15, monthTotalDays: 30 })).toBe(2000);
  });

  it('积分补发向上取整到 1', () => {
    expect(upgradeCreditBonus({ targetMonthlyCredits: 6001, currentMonthlyCredits: 6000, remainingDays: 1, monthTotalDays: 30 })).toBe(1);
  });

  it('降级不补发', () => {
    expect(upgradeCreditBonus({ targetMonthlyCredits: 3000, currentMonthlyCredits: 6000, remainingDays: 15, monthTotalDays: 30 })).toBe(0);
  });
});
