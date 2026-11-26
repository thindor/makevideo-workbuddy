import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { QueueService } from './queue.service';

@Injectable()
export class OutboxDispatcher implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(OutboxDispatcher.name);
  private timer?: NodeJS.Timeout;
  private maintenanceTimer?: NodeJS.Timeout;
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly queue: QueueService,
  ) {}

  onModuleInit(): void {
    this.timer = setInterval(() => void this.tick(), 5000);
    this.timer.unref?.();
    // 每小时触发一次维护任务：月度积分发放、到期清零、订单过期
    this.maintenanceTimer = setInterval(() => {
      void this.queue.enqueue('MAINTENANCE', { jobKind: 'MAINTENANCE' }, `maintenance-${new Date().toISOString().slice(0, 13)}`);
    }, 3600_000);
    this.maintenanceTimer.unref?.();
  }

  onModuleDestroy(): void {
    clearInterval(this.timer);
    clearInterval(this.maintenanceTimer);
  }

  async tick(): Promise<void> {
    if (this.running) {
      return;
    }
    this.running = true;
    try {
      const events = await this.prisma.outboxEvent.findMany({
        where: { status: 'PENDING' },
        orderBy: { createdAt: 'asc' },
        take: 20,
      });
      for (const event of events) {
        try {
          // BullMQ 自定义 jobId 不允许包含冒号，用连字符分隔
          await this.queue.enqueue(event.eventType, event.payload, `outbox-${event.id}`);
          await this.prisma.outboxEvent.update({
            where: { id: event.id },
            data: { status: 'PUBLISHED', publishedAt: new Date() },
          });
        } catch (error) {
          await this.prisma.outboxEvent.update({
            where: { id: event.id },
            data: { attempts: { increment: 1 }, lastError: (error as Error).message },
          });
        }
      }
    } catch (error) {
      this.logger.debug(`Outbox poll skipped: ${(error as Error).message}`);
    } finally {
      this.running = false;
    }
  }
}
