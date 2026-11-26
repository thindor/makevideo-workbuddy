import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Queue } from 'bullmq';

@Injectable()
export class QueueService implements OnModuleDestroy {
  private readonly logger = new Logger(QueueService.name);
  private queue?: Queue;

  constructor(private readonly config: ConfigService) {}

  private getQueue(): Queue {
    if (!this.queue) {
      const url = new URL(this.config.get<string>('redisUrl') ?? 'redis://127.0.0.1:6379');
      this.queue = new Queue('generation', {
        connection: {
          host: url.hostname,
          port: Number(url.port || 6379),
          username: url.username || undefined,
          password: url.password || undefined,
          db: Number(url.pathname.replace('/', '') || 0),
        },
      });
      this.queue.on('error', (error: Error) => {
        this.logger.warn(`Queue error: ${error.message}`);
      });
    }
    return this.queue;
  }

  async enqueue(name: string, payload: unknown, jobId?: string): Promise<void> {
    await this.getQueue().add(name, payload, {
      jobId,
      attempts: 1,
      removeOnComplete: 1000,
      removeOnFail: 5000,
    });
  }

  async onModuleDestroy(): Promise<void> {
    await this.queue?.close().catch(() => undefined);
  }
}
