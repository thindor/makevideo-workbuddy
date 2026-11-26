import { Controller, Get, Req, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { PrismaService } from './prisma/prisma.service';
import { RequestWithUser, SessionGuard } from './auth/guards';

@ApiTags('credits')
@Controller('credits')
@UseGuards(SessionGuard)
export class CreditsController {
  constructor(private readonly prisma: PrismaService) {}

  @Get('balance')
  async balance(@Req() req: RequestWithUser) {
    const workspaceId = req.user!.workspaceId;
    const [aggregate, batches] = await Promise.all([
      this.prisma.creditLedgerEntry.aggregate({
        where: { workspaceId },
        _sum: { amount: true },
      }),
      this.prisma.creditBatch.findMany({
        where: { workspaceId, remainingCredits: { gt: 0 }, expiresAt: { gt: new Date() } },
        select: { id: true, type: true, remainingCredits: true, expiresAt: true },
        orderBy: { expiresAt: 'asc' },
      }),
    ]);

    return {
      availableCredits: aggregate._sum.amount ?? 0,
      batches,
    };
  }

  @Get('ledger')
  async ledger(@Req() req: RequestWithUser) {
    return this.prisma.creditLedgerEntry.findMany({
      where: { workspaceId: req.user!.workspaceId },
      orderBy: { createdAt: 'desc' },
      take: 100,
      select: {
        id: true,
        type: true,
        amount: true,
        balanceAfter: true,
        reason: true,
        reference: true,
        createdAt: true,
      },
    });
  }
}
