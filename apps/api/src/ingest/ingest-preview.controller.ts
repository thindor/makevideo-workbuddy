import { Body, Controller, Post, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { IsString, MaxLength } from 'class-validator';
import { SessionGuard } from '../auth/guards';
import { ArticleFetchService } from './article-fetch.service';
import { MediaIngestService } from './media-ingest.service';

class PreviewUrlDto {
  @IsString()
  @MaxLength(2048)
  url!: string;
}

/**
 * 建项目前先抓取预览：只返回标题/正文/媒体地址，不写库、不扣积分。
 * 用户在前端确认或修改后再正式导入，避免抓错文章却已经建了项目。
 */
@ApiTags('ingest')
@Controller('ingest')
@UseGuards(SessionGuard)
export class IngestPreviewController {
  constructor(
    private readonly fetcher: ArticleFetchService,
    private readonly media: MediaIngestService,
  ) {}

  @Post('preview')
  async preview(@Body() dto: PreviewUrlDto) {
    const page = await this.fetcher.fetchSafely(String(dto.url ?? '').trim());
    const article = this.fetcher.extractArticle(page.html);
    const extracted = this.media.extractMediaUrls(page.html);
    return {
      url: page.finalUrl,
      title: article.title,
      author: article.author,
      publishedAt: article.publishedAt?.toISOString() ?? null,
      contentText: article.contentText,
      charCount: article.charCount,
      images: extracted.images,
      videos: extracted.videos,
      inlineImages: extracted.inlineImages,
    };
  }
}
