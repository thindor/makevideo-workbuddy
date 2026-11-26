import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { ProvidersModule } from '../providers/providers.module';
import { ArticleFetchService } from './article-fetch.service';
import { IngestController } from './ingest.controller';
import { IngestPreviewController } from './ingest-preview.controller';
import { MediaIngestService } from './media-ingest.service';

@Module({
  imports: [AuthModule, ProvidersModule],
  controllers: [IngestController, IngestPreviewController],
  providers: [ArticleFetchService, MediaIngestService],
  exports: [ArticleFetchService],
})
export class IngestModule {}
