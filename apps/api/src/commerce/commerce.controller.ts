import { Body, Controller, Get, Param, Post, Query, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { BillingPeriod, OrderStatus, PaymentProvider } from '@prisma/client';
import { SessionGuard, RequestWithUser } from '../auth/guards';
import { Req } from '@nestjs/common';
import { CommerceService } from './commerce.service';

@ApiTags('commerce')
@Controller()
export class CommerceController {
  constructor(private readonly commerce: CommerceService) {}

  @Post('subscriptions/quote')
  @UseGuards(SessionGuard)
  async quote(@Body() body: { tierId: string; period: BillingPeriod }) {
    return this.commerce.quote(body.tierId, body.period);
  }

  @Post('subscriptions')
  @UseGuards(SessionGuard)
  async createSubscription(
    @Req() req: RequestWithUser,
    @Body() body: { quoteToken: string; provider?: PaymentProvider; kind?: 'SUBSCRIPTION' | 'RENEWAL' },
  ) {
    return this.commerce.createOrder({
      workspaceId: req.user!.workspaceId,
      actorId: req.user!.id,
      kind: body.kind ?? 'SUBSCRIPTION',
      provider: body.provider ?? PaymentProvider.ALIPAY,
      quoteToken: body.quoteToken,
    });
  }

  @Get('subscriptions/current')
  @UseGuards(SessionGuard)
  async current(@Req() req: RequestWithUser) {
    return this.commerce.currentSubscription(req.user!.workspaceId);
  }

  @Post('subscriptions/:id/upgrade-quote')
  @UseGuards(SessionGuard)
  async upgradeQuote(@Req() req: RequestWithUser, @Param('id') id: string) {
    const sub = await this.commerce.currentSubscription(req.user!.workspaceId);
    if (!sub || sub.id !== id) {
      return { available: false, reason: '没有可升级的有效订阅' };
    }
    return {
      available: true,
      current: {
        planName: sub.plan.name,
        tierId: sub.creditTierVersionId,
        monthlyCredits: sub.monthlyCredits,
        period: sub.period,
        expiresAt: sub.expiresAt.toISOString(),
      },
      hint: '可升级到更高积分档位；补差按当前账期剩余自然日计算，不支持降级。',
    };
  }

  @Post('subscriptions/:id/upgrade')
  @UseGuards(SessionGuard)
  async upgrade(
    @Req() req: RequestWithUser,
    @Param('id') id: string,
    @Body() body: { tierId: string; quoteToken: string; provider?: PaymentProvider },
  ) {
    return this.commerce.createOrder({
      workspaceId: req.user!.workspaceId,
      actorId: req.user!.id,
      kind: 'UPGRADE',
      provider: body.provider ?? PaymentProvider.ALIPAY,
      quoteToken: body.quoteToken,
      targetTierId: body.tierId,
    });
  }

  @Post('credit-pack-orders')
  @UseGuards(SessionGuard)
  async creditPackOrder(
    @Req() req: RequestWithUser,
    @Body() body: { creditPackId: string; provider?: PaymentProvider },
  ) {
    return this.commerce.createOrder({
      workspaceId: req.user!.workspaceId,
      actorId: req.user!.id,
      kind: 'CREDIT_PACK',
      provider: body.provider ?? PaymentProvider.ALIPAY,
      creditPackId: body.creditPackId,
    });
  }

  @Get('orders')
  @UseGuards(SessionGuard)
  async orders(
    @Req() req: RequestWithUser,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
    @Query('status') status?: OrderStatus,
  ) {
    return this.commerce.listOrders(
      req.user!.workspaceId,
      Number(page ?? 1),
      Math.min(100, Number(pageSize ?? 20)),
      status,
    );
  }

  @Get('orders/:id')
  @UseGuards(SessionGuard)
  async order(@Req() req: RequestWithUser, @Param('id') id: string) {
    return this.commerce.getOrder(req.user!.workspaceId, id);
  }

  @Post('orders/:id/transfer-declared')
  @UseGuards(SessionGuard)
  async declareTransfer(
    @Req() req: RequestWithUser,
    @Param('id') id: string,
    @Body() body: { note: string; receiptKey?: string },
  ) {
    return this.commerce.declareTransfer(req.user!.workspaceId, id, body.note ?? '', body.receiptKey);
  }

  /** 沙箱支付：明确标识，仅在未接入真实商户凭证时用于功能验收。 */
  @Post('orders/:id/sandbox-pay')
  @UseGuards(SessionGuard)
  async sandboxPay(@Req() req: RequestWithUser, @Param('id') id: string) {
    return this.commerce.sandboxPay(req.user!.workspaceId, id, req.user!.id);
  }

  @Post('webhooks/payments/:provider')
  async webhook(
    @Param('provider') provider: PaymentProvider,
    @Body() body: { orderNo?: string; amountCny?: number; transactionId?: string; signature?: string },
  ) {
    return this.commerce.handlePaymentWebhook(provider, body);
  }

  /** 管理维护任务：手动触发月度发放/到期清零/订单过期。验收用。 */
  @Post('maintenance/run')
  @UseGuards(SessionGuard)
  async runMaintenance() {
    return this.commerce.runMaintenance();
  }
}
