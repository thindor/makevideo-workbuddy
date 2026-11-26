/** 订阅账期与升级补差的纯计算函数，便于单测与规则复核。 */
export const PERIOD_MONTHS = { MONTHLY: 1, QUARTERLY: 3, YEARLY: 12 } as const;

/** 逐月顺延，遇目标月无对应日取该月最后一日。 */
export function addMonthsClamped(date: Date, months: number): Date {
  const result = new Date(date.getTime());
  const targetMonth = result.getMonth() + months;
  const day = result.getDate();
  result.setMonth(targetMonth, 1);
  const lastDay = new Date(result.getFullYear(), result.getMonth() + 1, 0).getDate();
  result.setDate(Math.min(day, lastDay));
  return result;
}

/** 自然日差，向上取整，最少 0。 */
export function daysBetween(start: Date, end: Date): number {
  return Math.max(0, Math.ceil((end.getTime() - start.getTime()) / 86_400_000));
}

/** 升级补差：按当前账期剩余自然日占比，四舍五入到人民币分。 */
export function upgradePriceDiff(params: {
  targetPriceCnyFen: number;
  currentPriceCnyFen: number;
  remainingDays: number;
  totalDays: number;
}): number {
  const { targetPriceCnyFen, currentPriceCnyFen, remainingDays, totalDays } = params;
  if (totalDays <= 0) return 0;
  return Math.round(((targetPriceCnyFen - currentPriceCnyFen) * remainingDays) / totalDays);
}

/** 升级当月积分补发：按剩余自然日占比，向上取整到 1 积分。 */
export function upgradeCreditBonus(params: {
  targetMonthlyCredits: number;
  currentMonthlyCredits: number;
  remainingDays: number;
  monthTotalDays: number;
}): number {
  const { targetMonthlyCredits, currentMonthlyCredits, remainingDays, monthTotalDays } = params;
  if (monthTotalDays <= 0 || targetMonthlyCredits <= currentMonthlyCredits) return 0;
  return Math.ceil(((targetMonthlyCredits - currentMonthlyCredits) * remainingDays) / monthTotalDays);
}

/** 订阅月结束日：不超过订阅到期日。 */
export function subscriptionMonthEnd(startedAt: Date, monthIndex: number, expiresAt: Date): Date {
  const end = addMonthsClamped(startedAt, monthIndex);
  return end > expiresAt ? expiresAt : end;
}
