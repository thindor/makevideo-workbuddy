import { Body, Controller, Param, Post, Req, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Prisma, ProjectStage } from '@prisma/client';
import { IsArray, IsOptional, IsString, MaxLength } from 'class-validator';
import { RequestWithUser, SessionGuard } from '../auth/guards';
import { PrismaService } from '../prisma/prisma.service';
import { AppError, ErrorCode } from '../common/errors';
import { MediaIngestService, IngestMediaResult } from './media-ingest.service';
import { ArticleFetchService } from './article-fetch.service';
import { refererFor } from './url-safety';

class IngestUrlDto {
  @IsString()
  @MaxLength(2048)
  url!: string;
}

class IngestHtmlDto {
  /** 粘贴的富文本 HTML（保留图片与格式）。 */
  @IsString()
  html!: string;

  /** 可选标题；为空时从 HTML 提取。 */
  @IsOptional()
  @IsString()
  @MaxLength(200)
  title?: string;

  /** 可选来源链接（用于推断图片 Referer 与标记来源）。 */
  @IsOptional()
  @IsString()
  @MaxLength(2048)
  sourceUrl?: string;
}

class IngestMediaDto {
  @IsArray()
  @IsString({ each: true })
  @MaxLength(2048, { each: true })
  images?: string[];

  @IsArray()
  @IsString({ each: true })
  @MaxLength(2048, { each: true })
  videos?: string[];

  @IsOptional()
  @IsString()
  @MaxLength(2048)
  sourceUrl?: string;
}

@ApiTags('ingest')
@Controller('projects/:id/ingest')
@UseGuards(SessionGuard)
export class IngestController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly media: MediaIngestService,
    private readonly fetcher: ArticleFetchService,
  ) {}

  @Post('url')
  async importUrl(
    @Req() req: RequestWithUser,
    @Param('id') id: string,
    @Body() dto: IngestUrlDto,
  ) {
    const workspaceId = req.user!.workspaceId;
    const project = await this.prisma.project.findFirst({
      where: { id, workspaceId, deletedAt: null },
    });
    if (!project) {
      throw new AppError(ErrorCode.NOT_FOUND, '项目不存在', 404);
    }

    const page = await this.fetcher.fetchSafely(String(dto.url ?? '').trim());
    const article = this.fetcher.extractArticle(page.html);
    const now = new Date();
    const metadata = {
      source: 'url',
      finalUrl: page.finalUrl,
      fetchedAt: now.toISOString(),
      charCount: article.charCount,
    } as Prisma.InputJsonValue;

    const articleSourceId = await this.prisma.$transaction(async (tx) => {
      let sourceId = project.articleSourceId;
      if (sourceId) {
        await tx.articleSource.updateMany({
          where: { id: sourceId, workspaceId },
          data: {
            sourceType: 'URL',
            url: page.finalUrl,
            title: article.title,
            author: article.author,
            publishedAt: article.publishedAt,
            contentText: article.contentText,
            metadata,
            version: { increment: 1 },
          },
        });
      } else {
        const created = await tx.articleSource.create({
          data: {
            workspaceId,
            sourceType: 'URL',
            url: page.finalUrl,
            title: article.title,
            author: article.author,
            publishedAt: article.publishedAt,
            contentText: article.contentText,
            metadata,
          },
        });
        sourceId = created.id;
      }
      await tx.project.update({
        where: { id: project.id },
        data: { articleSourceId: sourceId, stage: ProjectStage.CONTENT_PENDING },
      });
      return sourceId;
    });

    // 抓取文章中的图片/视频，自动入库到素材库（失败不阻断正文导入）
    const extracted = this.media.extractMediaUrls(page.html);
    const media = await this.media.ingest(
      workspaceId,
      articleSourceId,
      extracted.images,
      extracted.videos,
      refererFor(page.finalUrl),
    );
    await this.updateMediaMetadata(articleSourceId, media);

    return {
      title: article.title,
      contentPreview: article.contentText.slice(0, 200),
      charCount: article.charCount,
      author: article.author,
      publishedAt: article.publishedAt,
      media,
    };
  }

  /** 粘贴富文本导入：HTML 保留图片与格式，正文提取为纯文本，媒体自动入库。 */
  @Post('html')
  async importHtml(
    @Req() req: RequestWithUser,
    @Param('id') id: string,
    @Body() dto: IngestHtmlDto,
  ) {
    const workspaceId = req.user!.workspaceId;
    const project = await this.prisma.project.findFirst({
      where: { id, workspaceId, deletedAt: null },
    });
    if (!project) {
      throw new AppError(ErrorCode.NOT_FOUND, '项目不存在', 404);
    }
    const html = String(dto.html ?? '');
    if (html.length < 20) {
      throw new AppError(ErrorCode.INVALID_INPUT, '粘贴内容为空，请复制文章正文后重试', 400);
    }

    // 富文本片段没有 <title>，标题优先用用户填写，否则从 <h1>/<p> 提取
    const headingMatch = html.match(/<h[12][^>]*>([\s\S]*?)<\/h[12]>/i)?.[1] ?? '';
    const title = (dto.title ?? '').trim() || this.fetcher.normalize(headingMatch).slice(0, 100) || project.title;
    const contentText = this.fetcher.normalize(html);
    const charCount = contentText.replace(/\s/g, '').length;
    if (charCount < 20) {
      throw new AppError(ErrorCode.INVALID_INPUT, `正文内容过少（${charCount} 字），请确认已复制文章正文`, 400);
    }

    const sourceUrl = dto.sourceUrl?.trim() || null;
    const metadata = {
      source: 'pasted-html',
      sourceUrl,
      fetchedAt: new Date().toISOString(),
      charCount,
      hasFormatting: /<(b|strong|h[1-6]|ul|ol|blockquote|em|i)\b/i.test(html),
    } as Prisma.InputJsonValue;

    const articleSourceId = await this.prisma.$transaction(async (tx) => {
      let sourceId = project.articleSourceId;
      if (sourceId) {
        await tx.articleSource.updateMany({
          where: { id: sourceId, workspaceId },
          data: {
            sourceType: sourceUrl ? 'URL' : 'PASTED_TEXT',
            url: sourceUrl,
            title,
            contentText,
            metadata,
            version: { increment: 1 },
          },
        });
      } else {
        const created = await tx.articleSource.create({
          data: {
            workspaceId,
            sourceType: sourceUrl ? 'URL' : 'PASTED_TEXT',
            url: sourceUrl,
            title,
            contentText,
            metadata,
          },
        });
        sourceId = created.id;
      }
      await tx.project.update({
        where: { id: project.id },
        data: { articleSourceId: sourceId, title, stage: ProjectStage.CONTENT_PENDING },
      });
      return sourceId;
    });

    const extracted = this.media.extractMediaUrls(html);
    const media = await this.media.ingest(
      workspaceId,
      articleSourceId,
      extracted.images,
      extracted.videos,
      refererFor(sourceUrl),
    );
    media.skipped.inlineImages = extracted.inlineImages;
    await this.updateMediaMetadata(articleSourceId, media);

    return {
      title,
      contentPreview: contentText.slice(0, 200),
      charCount,
      media,
    };
  }

  /** 对已建项目补抓媒体（前端在粘贴模式下先建项目再传 HTML 的场景）。 */
  @Post('media')
  async importMedia(
    @Req() req: RequestWithUser,
    @Param('id') id: string,
    @Body() dto: IngestMediaDto,
  ) {
    const workspaceId = req.user!.workspaceId;
    const project = await this.prisma.project.findFirst({
      where: { id, workspaceId, deletedAt: null },
    });
    if (!project) {
      throw new AppError(ErrorCode.NOT_FOUND, '项目不存在', 404);
    }
    if (!project.articleSourceId) {
      throw new AppError(ErrorCode.INVALID_STATE, '请先导入文章正文', 409);
    }
    const media = await this.media.ingest(
      workspaceId,
      project.articleSourceId,
      dto.images ?? [],
      dto.videos ?? [],
      refererFor(dto.sourceUrl),
    );
    await this.updateMediaMetadata(project.articleSourceId, media);
    return { media };
  }

  /** 把媒体抓取结果汇总写回 ArticleSource.metadata，便于追溯。 */
  private async updateMediaMetadata(articleSourceId: string, media: IngestMediaResult): Promise<void> {
    const source = await this.prisma.articleSource.findUnique({ where: { id: articleSourceId } });
    if (!source) return;
    const previous = (source.metadata ?? {}) as Record<string, unknown>;
    await this.prisma.articleSource.update({
      where: { id: articleSourceId },
      data: {
        metadata: {
          ...previous,
          importedImages: media.images.map((i) => ({ assetId: i.assetId, sourceUrl: i.sourceUrl })),
          importedVideos: media.videos.map((v) => ({ assetId: v.assetId, sourceUrl: v.sourceUrl })),
          importWarnings: media.warnings,
          importedAt: new Date().toISOString(),
        } as Prisma.InputJsonValue,
      },
    });
  }

}
