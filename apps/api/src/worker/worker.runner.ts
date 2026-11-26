import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Worker, Job } from 'bullmq';
import { TaskProcessor } from './task.processor';

@Injectable()
export class WorkerRunner implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(WorkerRunner.name);
  private worker?: Worker;

  constructor(
    private readonly config: ConfigService,
    private readonly processor: TaskProcessor,
  ) {}

  onModuleInit(): void {
    const url = new URL(this.config.get<string>('redisUrl') ?? 'redis://127.0.0.1:6379');
    const concurrency = Math.max(1, Number(this.config.get<number>('workerConcurrency') ?? 2));
    this.worker = new Worker(
      'generation',
      async (job: Job) => this.processor.handle(job),
      {
        connection: {
          host: url.hostname,
          port: Number(url.port || 6379),
          username: url.username || undefined,
          password: url.password || undefined,
          db: Number(url.pathname.replace('/', '') || 0),
        },
        concurrency,
      },
    );
    this.worker.on('completed', (job) => this.logger.log(`Job ${job.id} completed`));
    this.worker.on('failed', (job, error) =>
      this.logger.warn(`Job ${job?.id} failed: ${error.message}`),
    );
    this.worker.on('error', (error) => this.logger.warn(`Worker error: ${error.message}`));
    this.logger.log(`Generation worker started, concurrency=${concurrency}`);
  }

  async onModuleDestroy(): Promise<void> {
    await this.worker?.close().catch(() => undefined);
  }
}
