import { Controller, Get } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { PrismaService } from './prisma/prisma.service';

@ApiTags('catalog')
@Controller('catalog')
export class CatalogController {
  constructor(private readonly prisma: PrismaService) {}

  @Get('plans')
  async plans() {
    const plans = await this.prisma.plan.findMany({
      where: { status: 'PUBLISHED' },
      include: {
        tiers: {
          include: { prices: true },
          orderBy: { sortOrder: 'asc' },
        },
      },
      orderBy: { code: 'asc' },
    });

    return plans.map((plan) => ({
      id: plan.id,
      code: plan.code,
      name: plan.name,
      tiers: plan.tiers.map((tier) => ({
        id: tier.id,
        monthlyCredits: tier.monthlyCredits,
        isDefault: tier.isDefault,
        sortOrder: tier.sortOrder,
        prices: Object.fromEntries(
          tier.prices.map((price) => [price.period, price.amountCny]),
        ),
      })),
    }));
  }

  // 积分包的额度与价格属于公开目录信息；实际下单接口仍需登录并校验有效套餐。
  @Get('credit-packs')
  async creditPacks() {
    return this.prisma.creditPack.findMany({
      where: { status: 'ENABLED' },
      select: { id: true, code: true, credits: true, priceCny: true },
      orderBy: { priceCny: 'asc' },
    });
  }
}
