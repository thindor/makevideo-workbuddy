import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { CREDIT_RULES_KEY, creditRules } from '../config/defaults';

type OperationKey = keyof typeof creditRules.operations;
type RuleSet = {
  currencyPerCreditCny: number;
  operations: Record<OperationKey, number>;
  failurePolicy: Record<keyof typeof creditRules.failurePolicy, string>;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/**
 * 积分规则以管理后台 ConfigSetting 为准，缺省项回落到代码默认值。
 * 每次定价都读库：后台保存后下一次操作立即生效，不需要重启。
 */
@Injectable()
export class CreditRulesService {
  constructor(private readonly prisma: PrismaService) {}

  async get(): Promise<RuleSet> {
    const setting = await this.prisma.configSetting.findUnique({ where: { key: CREDIT_RULES_KEY } });
    if (!setting || !isRecord(setting.value)) return creditRules as RuleSet;
    const value = setting.value;
    const storedOps = isRecord(value.operations) ? value.operations : {};
    const storedPolicy = isRecord(value.failurePolicy) ? value.failurePolicy : {};
    const operations = { ...creditRules.operations } as Record<OperationKey, number>;
    for (const key of Object.keys(operations) as OperationKey[]) {
      const candidate = Number(storedOps[key]);
      if (Number.isFinite(candidate) && candidate >= 0) operations[key] = candidate;
    }
    const failurePolicy = { ...creditRules.failurePolicy } as Record<keyof typeof creditRules.failurePolicy, string>;
    for (const key of Object.keys(failurePolicy) as Array<keyof typeof failurePolicy>) {
      if (typeof storedPolicy[key] === 'string') failurePolicy[key] = storedPolicy[key] as string;
    }
    const currency = Number(value.currencyPerCreditCny);
    return {
      currencyPerCreditCny: Number.isFinite(currency) && currency > 0 ? currency : creditRules.currencyPerCreditCny,
      operations,
      failurePolicy,
    };
  }

  async operation(key: OperationKey): Promise<number> {
    const rules = await this.get();
    return rules.operations[key];
  }
}
