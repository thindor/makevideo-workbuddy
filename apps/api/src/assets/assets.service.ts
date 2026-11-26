import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Asset, AssetStatus, DeletionStatus, Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service';
import { StorageProvider } from '../providers/storage.provider';
import { AppError, ErrorCode } from '../common/errors';
import { lifecycleRetention, usageLimits } from '../config/defaults';
import { CompleteAssetDto, ListAssetsDto, UpdateAssetDto, UploadAuthorizationDto } from './dto';

const MIME_EXTENSIONS: Record<string, string> = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'video/mp4': '.mp4',
  'video/webm': '.webm',
  'video/quicktime': '.mov',
};

/** 单个上传文件大小上限：500MB（与 limits.usage 中配置一致）。 */
const MAX_UPLOAD_BYTES = usageLimits.maxVideoUploadBytes;
const SHA256_PATTERN = /^[0-9a-f]{64}$/i;

@Injectable()
export class AssetsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageProvider,
    private readonly config: ConfigService,
  ) {}

  /** 生成一次性上传授权。objectKey 由服务端生成，不接受客户端传入。 */
  async createUploadAuthorization(
    workspaceId: string,
    dto: UploadAuthorizationDto,
  ): Promise<{ assetId: string; uploadUrl: string; objectKey: string; expiresIn: number }> {
    const mimeType = String(dto.mimeType ?? '').toLowerCase();
    const extension = MIME_EXTENSIONS[mimeType];
    if (!extension) {
      throw new AppError(
        ErrorCode.INVALID_INPUT,
        `不支持的文件类型 ${dto.mimeType || '(空)'}，仅支持 PNG/JPEG/WebP/GIF 图片与 MP4/WebM/MOV 视频`,
        400,
      );
    }
    if (!Number.isInteger(dto.sizeBytes) || dto.sizeBytes <= 0) {
      throw new AppError(ErrorCode.INVALID_INPUT, '文件大小必须为正整数', 400);
    }
    if (dto.sizeBytes > MAX_UPLOAD_BYTES) {
      throw new AppError(ErrorCode.INVALID_INPUT, '文件大小超过上限 500MB，请压缩后重试', 400);
    }

    const objectKey = `assets/${workspaceId}/${randomUUID()}${extension}`;
    const upload = await this.storage.createUploadUrl(objectKey, mimeType, dto.sizeBytes);
    const name = String(dto.fileName ?? '')
      .replace(/[\r\n\u0000-\u001f]/g, '')
      .trim()
      .slice(0, 200) || '未命名素材';

    const asset = await this.prisma.asset.create({
      data: {
        workspaceId,
        objectKey,
        name,
        mimeType,
        sizeBytes: dto.sizeBytes,
        licenseDeclared: dto.licenseDeclared ?? false,
        uploaderNote: dto.uploaderNote ?? null,
        tags: dto.tags === undefined ? undefined : (dto.tags as Prisma.InputJsonValue),
        status: AssetStatus.PROCESSING,
      },
    });
    return { assetId: asset.id, uploadUrl: upload.url, objectKey, expiresIn: upload.expiresIn };
  }

  /** 上传完成后由服务端确认入库，媒体元信息以调用方解析结果为准。 */
  async complete(workspaceId: string, id: string, dto: CompleteAssetDto): Promise<Asset> {
    const asset = await this.findOwned(workspaceId, id);
    if (asset.deletedAt) {
      throw new AppError(ErrorCode.INVALID_STATE, '素材已删除，无法完成上传', 409);
    }
    if (dto.sha256 !== undefined && !SHA256_PATTERN.test(dto.sha256)) {
      throw new AppError(ErrorCode.INVALID_INPUT, 'sha256 必须为 64 位十六进制字符串', 400);
    }
    const data: Prisma.AssetUpdateInput = { status: AssetStatus.READY };
    if (dto.sha256 !== undefined) data.sha256 = dto.sha256;
    if (dto.mediaMeta !== undefined) {
      data.mediaMeta = dto.mediaMeta as Prisma.InputJsonValue;
    }
    return this.prisma.asset.update({ where: { id: asset.id }, data });
  }

  async list(
    workspaceId: string,
    query: ListAssetsDto,
  ): Promise<{ items: Asset[]; total: number; page: number; pageSize: number }> {
    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? 20;
    const where: Prisma.AssetWhereInput = { workspaceId, deletedAt: null };
    const keyword = query.keyword?.trim();
    if (keyword) {
      where.name = { contains: keyword, mode: 'insensitive' };
    }
    if (query.mimeType) {
      where.mimeType = { startsWith: query.mimeType === 'image' ? 'image/' : 'video/' };
    }
    if (query.status) {
      where.status = query.status;
    }
    const [items, total] = await this.prisma.$transaction([
      this.prisma.asset.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.asset.count({ where }),
    ]);
    return { items, total, page, pageSize };
  }

  async detail(workspaceId: string, id: string): Promise<Asset & { previewUrl: string | null }> {
    const asset = await this.findOwned(workspaceId, id);
    const previewUrl = asset.deletedAt
      ? null
      : await this.storage.createDownloadUrl(asset.objectKey);
    return { ...asset, previewUrl };
  }

  async update(workspaceId: string, id: string, dto: UpdateAssetDto): Promise<Asset> {
    const asset = await this.findOwned(workspaceId, id);
    if (asset.deletedAt) {
      throw new AppError(ErrorCode.INVALID_STATE, '素材已删除，无法编辑', 409);
    }
    const data: Prisma.AssetUpdateInput = {};
    if (dto.name !== undefined) data.name = dto.name;
    if (dto.tags !== undefined) data.tags = dto.tags as Prisma.InputJsonValue;
    if (dto.licenseInfo !== undefined) data.licenseInfo = dto.licenseInfo;
    if (dto.licenseDeclared !== undefined) data.licenseDeclared = dto.licenseDeclared;
    return this.prisma.asset.update({ where: { id: asset.id }, data });
  }

  /** 软删除：登记 30 天后的物理清理任务，并返回镜头引用提示。 */
  async softDelete(
    workspaceId: string,
    id: string,
  ): Promise<{ success: true; referenceCount: number; referenceWarning: string | null }> {
    const asset = await this.findOwned(workspaceId, id);
    if (asset.deletedAt) {
      throw new AppError(ErrorCode.INVALID_STATE, '素材已在删除队列中', 409);
    }
    return this.prisma.$transaction(async (tx) => {
      const referenceCount = await tx.shotCandidate.count({ where: { assetId: asset.id } });
      await tx.asset.update({
        where: { id: asset.id },
        data: { deletedAt: new Date(), status: AssetStatus.DELETING },
      });
      await tx.dataDeletionTask.create({
        data: {
          workspaceId,
          targetType: 'Asset',
          targetId: asset.id,
          status: DeletionStatus.PENDING,
          scheduledAt: new Date(Date.now() + lifecycleRetention.softDeleteWindowDays * 24 * 60 * 60 * 1000),
        },
      });
      return {
        success: true as const,
        referenceCount,
        referenceWarning:
          referenceCount > 0
            ? `该素材仍被 ${referenceCount} 个镜头候选引用，删除后相关引用将失效，请先替换素材。`
            : null,
      };
    });
  }

  async createSignedUrl(
    workspaceId: string,
    id: string,
  ): Promise<{ url: string; objectKey: string; expiresIn: number }> {
    const asset = await this.findOwned(workspaceId, id);
    if (asset.deletedAt) {
      throw new AppError(ErrorCode.INVALID_STATE, '素材已删除，无法生成访问链接', 409);
    }
    const url = await this.storage.createDownloadUrl(asset.objectKey);
    return {
      url,
      objectKey: asset.objectKey,
      expiresIn: this.config.get<number>('signedUrlTtlSeconds') ?? 900,
    };
  }

  async usage(workspaceId: string, id: string) {
    const asset = await this.findOwned(workspaceId, id);
    const candidates = await this.prisma.shotCandidate.findMany({
      where: { assetId: asset.id },
      include: { shot: { include: { project: { select: { id: true, title: true, workspaceId: true } } } } },
      orderBy: { createdAt: 'desc' },
    });
    return candidates
      .filter((candidate) => candidate.shot?.project?.workspaceId === workspaceId)
      .map((candidate) => ({
        candidateId: candidate.id,
        shotId: candidate.shotId,
        shotOrdinal: candidate.shot?.ordinal ?? null,
        projectId: candidate.shot?.project?.id ?? null,
        projectTitle: candidate.shot?.project?.title ?? null,
        source: candidate.source,
        status: candidate.status,
        inPointMs: candidate.inPointMs,
        outPointMs: candidate.outPointMs,
      }));
  }

  private async findOwned(workspaceId: string, id: string): Promise<Asset> {
    const asset = await this.prisma.asset.findFirst({ where: { id, workspaceId } });
    if (!asset) {
      throw new AppError(ErrorCode.NOT_FOUND, '素材不存在', 404);
    }
    return asset;
  }
}
