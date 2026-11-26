import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import OSS from 'ali-oss';
import { AppError, ErrorCode } from '../common/errors';

@Injectable()
export class StorageProvider {
  private readonly logger = new Logger(StorageProvider.name);
  private client?: OSS;

  constructor(private readonly config: ConfigService) {}

  private getClient(): OSS {
    if (!this.client) {
      const region = this.config.get<string>('oss.region') ?? '';
      const bucket = this.config.get<string>('oss.bucket') ?? '';
      const accessKeyId = this.config.get<string>('oss.accessKeyId') ?? '';
      const accessKeySecret = this.config.get<string>('oss.accessKeySecret') ?? '';
      if (!region || !bucket || !accessKeyId || !accessKeySecret) {
        throw new AppError(ErrorCode.PROVIDER_ERROR, 'OSS is not configured', 503);
      }
      this.client = new OSS({ region, bucket, accessKeyId, accessKeySecret, secure: true });
    }
    return this.client;
  }

  async createUploadUrl(
    objectKey: string,
    contentType: string,
    _maxBytes: number,
  ): Promise<{ url: string; objectKey: string; expiresIn: number }> {
    const expires = this.config.get<number>('signedUrlTtlSeconds') ?? 900;
    // ali-oss 的 signatureUrl 只识别顶层 'Content-Type' 参数；
    // 放在 headers 里或签入 Content-Length 都会导致签名不匹配（浏览器报 Failed to fetch）。
    const options = {
      method: 'PUT',
      expires,
      'Content-Type': contentType,
    };
    const url = this.getClient().signatureUrl(objectKey, options as never);
    return { url, objectKey, expiresIn: expires };
  }

  async createDownloadUrl(objectKey: string): Promise<string> {
    const expires = this.config.get<number>('signedUrlTtlSeconds') ?? 900;
    return this.getClient().signatureUrl(objectKey, { expires });
  }

  async putObject(objectKey: string, data: Buffer, contentType: string): Promise<void> {
    await this.getClient().put(objectKey, data, { headers: { 'Content-Type': contentType } });
  }

  async deleteObject(objectKey: string): Promise<void> {
    try {
      await this.getClient().delete(objectKey);
    } catch (error) {
      this.logger.warn(`Failed to delete OSS object ${objectKey}: ${(error as Error).message}`);
    }
  }

  /** 管理后台专用：删除失败必须抛错，不能静默吞掉。 */
  async removeObject(objectKey: string): Promise<void> {
    await this.getClient().delete(objectKey);
  }

  /** 列举对象（支持前缀与 marker 分页），供管理后台查看 OSS 文件。 */
  async listObjects(prefix = '', marker = '', maxKeys = 50): Promise<{
    objects: Array<{ name: string; size: number; lastModified: string; type: string }>;
    nextMarker: string | null;
    truncated: boolean;
  }> {
    const result = (await (this.getClient() as any).list({
      prefix,
      ...(marker ? { marker } : {}),
      'max-keys': Math.min(200, Math.max(1, Number(maxKeys) || 50)),
    })) as {
      objects?: Array<{ name?: string; size?: number | string; lastModified?: string | Date; type?: string }>;
      nextMarker?: string;
      isTruncated?: boolean;
    };
    return {
      objects: (result.objects ?? []).map((item) => ({
        name: String(item.name ?? ''),
        size: Number(item.size ?? 0),
        lastModified: item.lastModified ? new Date(item.lastModified).toISOString() : '',
        type: String(item.type ?? ''),
      })).filter((item) => Boolean(item.name)),
      nextMarker: result.nextMarker ?? null,
      truncated: Boolean(result.isTruncated),
    };
  }
}
