import { Injectable, Logger } from '@nestjs/common';
import { AssetStatus, Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service';
import { StorageProvider } from '../providers/storage.provider';
import { usageLimits } from '../config/defaults';
import {
  BROWSER_UA,
  MEDIA_FETCH_TIMEOUT_MS,
  refererFor,
  validatePublicUrl,
} from './url-safety';

export interface IngestMediaResult {
  images: Array<{ assetId: string; name: string; mimeType: string; sizeBytes: number; sourceUrl: string }>;
  videos: Array<{ assetId: string; name: string; mimeType: string; sizeBytes: number; sourceUrl: string }>;
  warnings: string[];
  skipped: { inlineImages: number; duplicates: number; unsupported: number };
}

interface RemoteMedia {
  url: string;
  buffer: Buffer;
  contentType: string;
}

const IMAGE_MIME_EXT: Record<string, string> = {
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/gif': '.gif',
};
const VIDEO_MIME_EXT: Record<string, string> = {
  'video/mp4': '.mp4',
  'video/webm': '.webm',
  'video/quicktime': '.mov',
};
const MAX_IMAGE_BYTES = 15 * 1024 * 1024;
const MAX_VIDEO_BYTES = usageLimits.maxVideoUploadBytes;
const MAX_MEDIA_COUNT = 30;

function decodeEntities(text: string): string {
  return text
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    })
    .replace(/&#(\d+);/g, (_, dec: string) => {
      const code = Number(dec);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    })
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&(?:#39|apos);/gi, "'")
    .replace(/&nbsp;/gi, ' ');
}

@Injectable()
export class MediaIngestService {
  private readonly logger = new Logger(MediaIngestService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageProvider,
  ) {}

  /** 从富文本 HTML 中提取图片/视频 URL（去内联 base64、去重）。 */
  extractMediaUrls(html: string): { images: string[]; videos: string[]; inlineImages: number } {
    const images: string[] = [];
    const videos: string[] = [];
    const seen = new Set<string>();
    let inlineImages = 0;

    const imgRegex = /<img\b[^>]*>/gi;
    let m: RegExpExecArray | null;
    while ((m = imgRegex.exec(html)) !== null) {
      const tag = m[0];
      const srcRaw =
        tag.match(/\bdata-src\s*=\s*["']([^"']+)["']/i)?.[1] ??
        tag.match(/\bsrc\s*=\s*["']([^"']+)["']/i)?.[1] ??
        '';
      const src = decodeEntities(srcRaw.trim());
      if (!src) continue;
      if (src.startsWith('data:')) {
        inlineImages += 1; // 内联 base64 图片跳过（浏览器已可直接显示，且体积大）
        continue;
      }
      if (!/^https?:\/\//i.test(src)) continue;
      if (!seen.has(src)) {
        seen.add(src);
        images.push(src);
      }
    }

    // 视频：优先 <video src> / <source src>，其次 <iframe src>（腾讯视频嵌入页）
    const videoSrcRegex = /<(?:video|source)\b[^>]*\bsrc\s*=\s*["']([^"']+)["'][^>]*>/gi;
    while ((m = videoSrcRegex.exec(html)) !== null) {
      const src = decodeEntities(m[1].trim());
      if (/^https?:\/\//i.test(src) && !seen.has(src)) {
        seen.add(src);
        videos.push(src);
      }
    }
    const iframeRegex = /<iframe\b[^>]*\bsrc\s*=\s*["']([^"']+)["'][^>]*>/gi;
    while ((m = iframeRegex.exec(html)) !== null) {
      const src = decodeEntities(m[1].trim());
      if (/^https?:\/\//i.test(src) && !seen.has(src)) {
        seen.add(src);
        videos.push(src);
      }
    }

    return { images: images.slice(0, MAX_MEDIA_COUNT), videos: videos.slice(0, 10), inlineImages };
  }

  /**
   * 下载图片/视频并入库到素材库。
   * 单个资源失败只记 warning，不影响其他资源与主导入流程。
   */
  async ingest(
    workspaceId: string,
    articleSourceId: string,
    imageUrls: string[],
    videoUrls: string[],
    referer: string,
  ): Promise<IngestMediaResult> {
    const result: IngestMediaResult = {
      images: [],
      videos: [],
      warnings: [],
      skipped: { inlineImages: 0, duplicates: 0, unsupported: 0 },
    };

    // 已抓取过的来源 URL 不重复入库（同一 workspace）
    const existing = await this.prisma.asset.findMany({
      where: { workspaceId, sourceUrl: { in: [...imageUrls, ...videoUrls] }, deletedAt: null },
      select: { sourceUrl: true },
    });
    const existingUrls = new Set(existing.map((a) => a.sourceUrl).filter(Boolean) as string[]);

    for (const url of imageUrls) {
      if (existingUrls.has(url)) {
        result.skipped.duplicates += 1;
        continue;
      }
      const remote = await this.download(url, referer, MAX_IMAGE_BYTES, IMAGE_MIME_EXT);
      if (!remote) {
        result.warnings.push(`图片下载失败：${this.shortUrl(url)}`);
        continue;
      }
      const saved = await this.saveAsset(workspaceId, articleSourceId, remote, 'image');
      if (saved) result.images.push(saved);
    }

    for (const url of videoUrls) {
      if (existingUrls.has(url)) {
        result.skipped.duplicates += 1;
        continue;
      }
      const remote = await this.download(url, referer, MAX_VIDEO_BYTES, VIDEO_MIME_EXT);
      if (!remote) {
        // 嵌入视频页（如腾讯视频）通常拿不到直链 mp4，记录来源即可
        result.warnings.push(`视频无法直接抓取（可能需从原平台下载）：${this.shortUrl(url)}`);
        result.skipped.unsupported += 1;
        continue;
      }
      const saved = await this.saveAsset(workspaceId, articleSourceId, remote, 'video');
      if (saved) result.videos.push(saved);
    }

    return result;
  }

  /** 安全下载单个资源：SSRF 校验 + Referer + 超时 + 大小/类型限制。 */
  private async download(
    url: string,
    referer: string,
    maxBytes: number,
    allowed: Record<string, string>,
  ): Promise<RemoteMedia | null> {
    try {
      await validatePublicUrl(url);
    } catch {
      this.logger.warn(`Blocked media URL by SSRF guard: ${url.slice(0, 120)}`);
      return null;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), MEDIA_FETCH_TIMEOUT_MS);
    try {
      const response = await fetch(url, {
        redirect: 'follow',
        signal: controller.signal,
        headers: {
          'User-Agent': BROWSER_UA,
          Referer: referer,
          Accept: 'image/avif,image/webp,image/apng,image/*,video/*,*/*;q=0.8',
        },
      });
      if (!response.ok) return null;
      const contentType = (response.headers.get('content-type') ?? '').split(';')[0].toLowerCase().trim();
      if (!allowed[contentType]) return null;
      const declaredLength = Number(response.headers.get('content-length') ?? 0);
      if (declaredLength > maxBytes) return null;

      const reader = response.body?.getReader();
      const chunks: Uint8Array[] = [];
      let total = 0;
      if (reader) {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          total += value.byteLength;
          if (total > maxBytes) {
            await reader.cancel().catch(() => undefined);
            return null;
          }
          chunks.push(value);
        }
      } else {
        const buf = Buffer.from(await response.arrayBuffer());
        if (buf.length > maxBytes) return null;
        chunks.push(buf);
        total = buf.length;
      }
      if (total === 0) return null;
      return { url, buffer: Buffer.concat(chunks.map((c) => Buffer.from(c))), contentType };
    } catch (error) {
      this.logger.warn(`Media download failed (${url.slice(0, 80)}): ${(error as Error).message}`);
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  /** 上传 OSS 并创建 Asset（licenseDeclared=false：来源为转载，需用户确认使用权）。 */
  private async saveAsset(
    workspaceId: string,
    articleSourceId: string,
    media: RemoteMedia,
    kind: 'image' | 'video',
  ): Promise<{ assetId: string; name: string; mimeType: string; sizeBytes: number; sourceUrl: string } | null> {
    const extMap = kind === 'image' ? IMAGE_MIME_EXT : VIDEO_MIME_EXT;
    const ext = extMap[media.contentType];
    const objectKey = `assets/${workspaceId}/import-${randomUUID()}${ext}`;
    try {
      await this.storage.putObject(objectKey, media.buffer, media.contentType);
      const asset = await this.prisma.asset.create({
        data: {
          workspaceId,
          objectKey,
          name: `${kind === 'image' ? '文章图片' : '文章视频'} ${new Date().toLocaleDateString('zh-CN')}`,
          mimeType: media.contentType,
          sizeBytes: media.buffer.length,
          sourceUrl: media.url,
          sourceArticleId: articleSourceId,
          status: AssetStatus.READY,
          licenseDeclared: false,
          uploaderNote: '从文章内容自动抓取，使用前请确认版权与使用权',
          tags: ['文章导入', kind] as unknown as Prisma.InputJsonValue,
        },
      });
      return {
        assetId: asset.id,
        name: asset.name,
        mimeType: asset.mimeType,
        sizeBytes: asset.sizeBytes,
        sourceUrl: media.url,
      };
    } catch (error) {
      this.logger.warn(`Failed to save imported ${kind}: ${(error as Error).message}`);
      return null;
    }
  }

  private shortUrl(url: string): string {
    return url.length > 90 ? `${url.slice(0, 90)}…` : url;
  }
}
