import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ConfigStatus, ProviderConfig, ProviderKind } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';

export const MODEL_ROUTING_KEY = 'models.routing';

export interface ResolvedModel {
  kind: ProviderKind;
  code: string;
  modelId: string;
  apiKey: string;
  /** OpenAI 兼容接口地址（TEXT）；TTS 可作为 WebSocket 地址覆盖 */
  baseUrl?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/**
 * 模型路由：同类型模型按后台配置的权重分流；
 * 开启亲和性后，一个项目从第一次调用起锁定同一个模型，避免中途换模型导致输出风格断裂。
 */
@Injectable()
export class ModelRouterService {
  private readonly logger = new Logger(ModelRouterService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {}

  async getAffinityEnabled(): Promise<boolean> {
    const setting = await this.prisma.configSetting.findUnique({ where: { key: MODEL_ROUTING_KEY } });
    if (!setting || !isRecord(setting.value)) return true;
    return setting.value.affinityEnabled !== false;
  }

  private async toResolved(model: ProviderConfig): Promise<ResolvedModel> {
    const capabilities = isRecord(model.capabilities) ? model.capabilities : {};
    const fallbackSecret = model.kind === ProviderKind.TEXT ? 'DEEPSEEK_API_KEY' : 'DASHSCOPE_API_KEY';
    const secretRef = model.secretRef?.trim() || fallbackSecret;
    const fallbackKey = model.kind === ProviderKind.TEXT
      ? this.config.get<string>('deepseek.apiKey') ?? ''
      : this.config.get<string>('dashscope.apiKey') ?? '';
    const apiKey = (secretRef ? process.env[secretRef] : '') || fallbackKey;
    const configuredBase = typeof capabilities.baseUrl === 'string' ? capabilities.baseUrl.trim() : '';
    const fallbackBase = model.kind === ProviderKind.TEXT
      ? this.config.get<string>('deepseek.baseUrl') ?? 'https://api.deepseek.com'
      : undefined;
    return {
      kind: model.kind,
      code: model.code,
      modelId: model.modelId,
      apiKey,
      ...(configuredBase || fallbackBase ? { baseUrl: configuredBase || fallbackBase } : {}),
    };
  }

  async resolve(kind: ProviderKind, projectId?: string): Promise<ResolvedModel | null> {
    const affinity = await this.getAffinityEnabled();
    const lockField = kind === ProviderKind.TTS ? 'ttsModelCode' : 'textModelCode';
    let project: { textModelCode: string | null; ttsModelCode: string | null } | null = null;
    if (projectId) {
      project = await this.prisma.project.findUnique({
        where: { id: projectId },
        select: { textModelCode: true, ttsModelCode: true },
      });
    }
    const lockedCode = project?.[lockField];

    if (affinity && lockedCode) {
      const locked = await this.prisma.providerConfig.findFirst({
        where: { kind, code: lockedCode, status: ConfigStatus.ENABLED },
        orderBy: { version: 'desc' },
      });
      if (locked) {
        return this.toResolved(locked);
      }
      this.logger.warn(`项目 ${projectId} 锁定的模型 ${lockedCode} 已不可用，重新按权重选择`);
    }

    const candidates = await this.prisma.providerConfig.findMany({
      where: { kind, status: ConfigStatus.ENABLED },
      orderBy: { createdAt: 'desc' },
    });
    if (candidates.length === 0) return null;

    // 同一 code 的多个版本只算一个候选，取最新版本参与分流。
    const latestByCode = new Map<string, ProviderConfig>();
    for (const item of candidates) {
      if (!latestByCode.has(item.code)) latestByCode.set(item.code, item);
    }
    const pool = [...latestByCode.values()];
    const weights = pool.map((item) => Math.max(1, Number(item.weight) || 1));
    const total = weights.reduce((sum, value) => sum + value, 0);
    let ticket = Math.random() * total;
    let chosen = pool[pool.length - 1];
    for (let i = 0; i < pool.length; i += 1) {
      ticket -= weights[i];
      if (ticket <= 0) { chosen = pool[i]; break; }
    }

    if (affinity && projectId && project) {
      await this.prisma.project.updateMany({
        where: { id: projectId, [lockField]: null },
        data: { [lockField]: chosen.code },
      });
    }
    return this.toResolved(chosen);
  }
}
