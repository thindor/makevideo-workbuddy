import { Injectable } from '@nestjs/common';
import { AppError, ErrorCode } from '../common/errors';
import { refererFor, validatePublicUrl } from './url-safety';

const FETCH_TIMEOUT_MS = 10_000;
// 公众号文章页面常年 3-8MB（内联 base64 图片、预载脚本），2MB 上限会让链接导入几乎不可用。
// 提到 8MB：正文仍有独立字数校验，提取阶段会剔除脚本/样式，不会把噪声当正文。
const MAX_BODY_BYTES = 8 * 1024 * 1024;
const MAX_REDIRECTS = 3;
const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

export interface FetchedPage {
  html: string;
  finalUrl: string;
}

export interface ExtractedArticle {
  title: string;
  author: string | null;
  publishedAt: Date | null;
  contentText: string;
  charCount: number;
}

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
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&(?:#39|apos);/gi, "'")
    .replace(/&mdash;/gi, '—')
    .replace(/&hellip;/gi, '…')
    .replace(/&middot;/gi, '·')
    .replace(/&[a-z]+;/gi, '');
}

/** 网页抓取与正文提取：供「预览」与「正式导入」复用，保证两处口径完全一致。 */
@Injectable()
export class ArticleFetchService {
  async fetchSafely(rawUrl: string): Promise<FetchedPage> {
    let current = rawUrl;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      const target = await validatePublicUrl(current);
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
      let response: Awaited<ReturnType<typeof fetch>>;
      try {
        response = await fetch(target.toString(), {
          redirect: 'manual',
          signal: controller.signal,
          headers: {
            'User-Agent': BROWSER_UA,
            Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
            'Accept-Language': 'zh-CN,zh;q=0.9',
          },
        });
      } catch (error) {
        const detail = controller.signal.aborted
          ? '抓取超时（10 秒）'
          : `网络请求失败（${(error as Error).message}）`;
        throw new AppError(ErrorCode.INVALID_INPUT, `${detail}，请稍后重试或手动粘贴正文`, 400);
      } finally {
        clearTimeout(timer);
      }

      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location');
        await response.body?.cancel().catch(() => undefined);
        if (!location) {
          throw new AppError(ErrorCode.INVALID_INPUT, '页面重定向缺少目标地址，请手动粘贴正文', 400);
        }
        if (hop === MAX_REDIRECTS) {
          throw new AppError(ErrorCode.INVALID_INPUT, '重定向次数超过 3 次，请手动粘贴正文', 400);
        }
        try {
          current = new URL(location, target).toString();
        } catch {
          throw new AppError(ErrorCode.INVALID_INPUT, '重定向地址无效，请手动粘贴正文', 400);
        }
        continue;
      }
      if (!response.ok) {
        throw new AppError(
          ErrorCode.INVALID_INPUT,
          `抓取失败：目标站点返回 HTTP ${response.status}，请手动复制正文粘贴导入`,
          400,
        );
      }
      const contentType = response.headers.get('content-type') ?? '';
      if (contentType && !/text\/html|application\/xhtml\+xml|text\/plain/i.test(contentType)) {
        throw new AppError(
          ErrorCode.INVALID_INPUT,
          `抓取失败：目标页面类型为 ${contentType.split(';')[0]}，仅支持网页，请手动粘贴正文`,
          400,
        );
      }
      const html = await this.readLimited(response);
      return { html, finalUrl: target.toString() };
    }
    throw new AppError(ErrorCode.INVALID_INPUT, '重定向次数超过 3 次，请手动粘贴正文', 400);
  }

  extractArticle(html: string): ExtractedArticle {
    const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    const ogTitleMatch =
      html.match(/<meta[^>]+(?:property|name)=["']og:title["'][^>]+content=["']([^"']+)["']/i) ??
      html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']og:title["']/i);
    const title =
      this.normalize(titleMatch?.[1] ?? '') || this.normalize(ogTitleMatch?.[1] ?? '') || '未命名文章';

    const authorMatch =
      html.match(/<meta[^>]+name=["']author["'][^>]+content=["']([^"']+)["']/i) ??
      html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+name=["']author["']/i);
    const author = this.normalize(authorMatch?.[1] ?? '') || null;

    const pubMatch =
      html.match(
        /<meta[^>]+(?:property|name)=["'](?:article:published_time|publishdate|pubdate|date)["'][^>]+content=["']([^"']+)["']/i,
      ) ??
      html.match(
        /<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["'](?:article:published_time|publishdate|pubdate|date)["']/i,
      ) ??
      html.match(/<time[^>]+datetime=["']([^"']+)["'][^>]*>/i);
    const parsed = pubMatch?.[1] ? new Date(pubMatch[1]) : null;
    const publishedAt = parsed && !Number.isNaN(parsed.getTime()) ? parsed : null;

    const cleaned = html
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/<(script|style|noscript|svg|iframe|header|footer|nav)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
      .replace(/<br\s*\/?>/gi, '\n');

    const paragraphs: string[] = [];
    const paragraphRegex = /<p\b[^>]*>([\s\S]*?)<\/p>/gi;
    let match: RegExpExecArray | null;
    while ((match = paragraphRegex.exec(cleaned)) !== null) {
      const text = this.normalize(match[1]);
      if (text) paragraphs.push(text);
    }

    // 正文少于 50 字时尝试从 article / 块级标签中补充，仍不足则明确报错。
    if (paragraphs.join('').replace(/\s/g, '').length < 50) {
      const articleMatch = cleaned.match(/<article\b[^>]*>([\s\S]*?)<\/article>/i);
      const source = articleMatch?.[1] ?? cleaned;
      const blocks = source
        .split(/<\/(?:p|div|section|h[1-6]|li|blockquote|article)>/i)
        .map((block) => this.normalize(block))
        .filter(Boolean);
      if (blocks.length > paragraphs.length) paragraphs.splice(0, paragraphs.length, ...blocks);
    }

    const contentText = paragraphs.join('\n\n').trim();
    const charCount = contentText.replace(/\s/g, '').length;
    if (charCount < 50) {
      throw new AppError(
        ErrorCode.INVALID_INPUT,
        `未能抓取到足够正文（仅 ${charCount} 字），页面可能依赖脚本渲染或禁止抓取。请手动复制正文粘贴导入。`,
        400,
      );
    }
    return { title, author, publishedAt, contentText, charCount };
  }

  normalize(text: string): string {
    return decodeEntities(text.replace(/<[^>]*>/g, ' '))
      .replace(/\u00a0/g, ' ')
      .replace(/[ \t]+/g, ' ')
      .replace(/ *\n */g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  /** 图片 Referer 统一走共享规则，避免预览与导入行为不一致。 */
  refererFor(url: string | null | undefined): string {
    return refererFor(url);
  }

  private async readLimited(response: Awaited<ReturnType<typeof fetch>>): Promise<string> {
    const reader = response.body?.getReader();
    if (!reader) {
      const text = await response.text();
      if (Buffer.byteLength(text, 'utf8') > MAX_BODY_BYTES) {
        throw new AppError(ErrorCode.INVALID_INPUT, '页面内容超过 8MB 上限，请手动粘贴正文导入', 400);
      }
      return text;
    }
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_BODY_BYTES) {
        await reader.cancel().catch(() => undefined);
        throw new AppError(ErrorCode.INVALID_INPUT, '页面内容超过 8MB 上限，请手动粘贴正文导入', 400);
      }
      chunks.push(value);
    }
    return Buffer.concat(chunks.map((chunk) => Buffer.from(chunk))).toString('utf8');
  }
}
