import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import WebSocket from 'ws';
import { AppError, ErrorCode } from '../common/errors';
import { ProviderKind } from '@prisma/client';
import { ModelRouterService } from './model-router.service';

export interface SynthesizeInput {
  text: string;
  voice?: string;
  responseFormat?: 'wav' | 'mp3' | 'pcm';
  projectId?: string;
}

export interface WordTimestamp {
  text: string;
  beginTime: number;
  endTime: number;
}

export interface SynthesizeResult {
  audio: Buffer;
  format: 'wav' | 'mp3' | 'pcm';
  estimatedDurationMs: number;
  wordTimestamps: WordTimestamp[];
  providerTaskId: string;
}

interface DashScopeMessage {
  header?: {
    event?: string;
    error_code?: string;
    error_message?: string;
  };
  payload?: {
    output?: {
      sentence?: {
        type?: string;
        words?: Array<{ text: string; begin_time: number; end_time: number }>;
      };
    };
    usage?: { total_tokens?: number; characters?: number };
  };
}

/**
 * qwen-audio-3.1-tts-flash 官方系统音色白名单。
 * 🔴 音色与模型必须匹配：曾把不存在的 longwan_v3.1 当成男声传入，
 * 服务端不报错而是静默兜底成默认女声（实测基频 202Hz，比女声还高），
 * 导致「选了男声却听到女声」。这里显式拦截，非法音色直接报清晰错误。
 * 来源：https://help.aliyun.com/zh/model-studio/qwen-audio-tts-voice-list
 */
export const QWEN_AUDIO_V3_1_VOICES = new Set([
  // 多语种 / 方言
  'longanhuan_v3.1', 'longanlingxin_v3.1', 'longanfengyue_v3.1', 'xunanchuan_v3.1',
  // 中文普通话
  'yuxiaoyun_v3.1', 'qiaoxiaojiao_v3.1', 'xiaxiaochen_v3.1', 'anmingyuan_v3.1',
  'wenhuaiqing_v3.1', 'anxiaolan_v3.1', 'xieshurou_v3.1', 'baiqinglan_v3.1',
  'xuyuyuan_v3.1', 'anruorou_v3.1', 'wenhuaizhi_v3.1', 'xiaoxingzhi_v3.1',
  'guyunshu_v3.1', 'huozhuoshi_v3.1', 'yeqinghe_v3.1', 'yunhuanhuan_v3.1',
  'xuxiaoqiao_v3.1', 'baianran_v3.1', 'xuyanchu_v3.1', 'yezhiqing_v3.1',
  'andi_v3.1', 'anyuqing_v3.1', 'linxiaoling_v3.1', 'longfeifei_v3.1',
  'longjing_v3.1', 'longqiang_v3.1', 'longyan_v3.1', 'longxiaobai_v3.1',
  'longyue_v3.1', 'longcheng_v3.1', 'longlaotie_v3.1', 'longshao_v3.1',
  'longshu_v3.1', 'longze_v3.1', 'longhao_v3.1', 'longjin_v3.1',
  'longnan_v3.1', 'longshuo_v3.1', 'longtian_v3.1', 'longxiaocheng_v3.1',
  'longke_v3.1', 'loongbella_v3.1',
  // 精品英文（仅英文文本）
  'Emily_v3.1', 'Luna_v3.1', 'Eric_v3.1', 'Luca_v3.1', 'Abby_v3.1',
  'Annie_v3.1', 'Ava_v3.1', 'Beth_v3.1', 'Katerina_v3.1', 'Jennifer_v3.1',
]);

/**
 * 阿里云百炼 Qwen-Audio-TTS WebSocket v1 协议（两阶段）：
 * 1. run-task（payload.input={}，参数在 payload.parameters）
 * 2. 收到 task-started 后 continue-task（文本在 payload.input.text）
 * 3. finish-task
 * 4. 音频通过二进制帧返回；事件走 JSON 文本帧；task-finished 结束。
 */
@Injectable()
export class TtsProvider {
  private readonly logger = new Logger(TtsProvider.name);

  constructor(
    private readonly config: ConfigService,
    private readonly router: ModelRouterService,
  ) {}

  async synthesize(input: SynthesizeInput): Promise<SynthesizeResult> {
    const routed = await this.router.resolve(ProviderKind.TTS, input.projectId);
    const apiKey = routed?.apiKey || this.config.get<string>('dashscope.apiKey') || '';
    const model = routed?.modelId ?? this.config.get<string>('dashscope.model') ?? 'qwen-audio-3.1-tts-flash';
    const voice = input.voice ?? this.config.get<string>('dashscope.voice') ?? 'longanhuan_v3.1';
    const format = input.responseFormat ?? 'mp3';
    if (!apiKey) {
      throw new AppError(ErrorCode.PROVIDER_ERROR, 'DASHSCOPE_API_KEY is not configured', 503);
    }
    // 只校验当前模型；未知模型（将来换模型）放行，由服务端自己报错，避免误伤。
    if (model === 'qwen-audio-3.1-tts-flash' && !QWEN_AUDIO_V3_1_VOICES.has(voice)) {
      throw new AppError(
        ErrorCode.INVALID_INPUT,
        `音色 ${voice} 不被模型 ${model} 支持，已阻止请求（避免服务端静默回退成默认女声）。请在音色列表中选择。`,
        400,
      );
    }

    const providerTaskId = randomUUID();
    const audioChunks: Buffer[] = [];
    const wordTimestamps: WordTimestamp[] = [];

    return new Promise<SynthesizeResult>((resolve, reject) => {
      const endpoint = routed?.baseUrl || 'wss://dashscope.aliyuncs.com/api-ws/v1/inference';
      const socket = new WebSocket(endpoint, {
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
      });
      let settled = false;
      let started = false;

      const finish = (error?: Error, result?: SynthesizeResult) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        socket.close();
        if (error) reject(error);
        else if (result) resolve(result);
      };
      const timer = setTimeout(
        () => finish(new AppError(ErrorCode.PROVIDER_ERROR, 'TTS request timed out', 504)),
        5 * 60 * 1000,
      );

      const send = (payload: object) => socket.send(JSON.stringify(payload));

      socket.on('open', () => {
        send({
          header: { action: 'run-task', task_id: providerTaskId, streaming: 'duplex' },
          payload: {
            input: {},
            task_group: 'audio',
            task: 'tts',
            function: 'SpeechSynthesizer',
            model,
            parameters: {
              text_type: 'PlainText',
              voice,
              format,
              sample_rate: 22050,
              word_timestamp_enabled: true,
            },
          },
        });
      });

      socket.on('message', (raw) => {
        // 注意：DashScope 把 JSON 事件帧也以二进制形式发送，
        // 不能靠 isBinary 区分音频，必须先尝试解析为 JSON 事件。
        const frame = Buffer.isBuffer(raw) ? raw : Buffer.from(raw as ArrayBuffer);
        let message: DashScopeMessage;
        try {
          message = JSON.parse(frame.toString('utf8')) as DashScopeMessage;
        } catch {
          // 非 JSON 帧才是真正的音频数据
          audioChunks.push(frame);
          return;
        }
        const event = message.header?.event;
        if (event === 'task-started') {
          started = true;
          const text = input.text.slice(0, 20000);
          send({
            header: { action: 'continue-task', task_id: providerTaskId, streaming: 'duplex' },
            payload: { input: { text } },
          });
          send({
            header: { action: 'finish-task', task_id: providerTaskId, streaming: 'duplex' },
            payload: { input: {} },
          });
        } else if (event === 'result-generated') {
          const sentence = message.payload?.output?.sentence;
          if (sentence?.words) {
            for (const w of sentence.words) {
              wordTimestamps.push({ text: w.text, beginTime: w.begin_time, endTime: w.end_time });
            }
          }
        } else if (event === 'task-finished') {
          if (!started || audioChunks.length === 0) {
            finish(new AppError(ErrorCode.PROVIDER_ERROR, 'TTS produced no audio', 502));
            return;
          }
          const durationMs = wordTimestamps.length
            ? Math.max(...wordTimestamps.map((w) => w.endTime))
            : estimateDuration(input.text);
          finish(undefined, {
            audio: Buffer.concat(audioChunks),
            format,
            estimatedDurationMs: durationMs,
            wordTimestamps,
            providerTaskId,
          });
        } else if (event === 'task-failed') {
          const detail = message.header?.error_message ?? message.header?.error_code ?? 'unknown error';
          this.logger.error(`DashScope TTS failed: ${detail}`);
          finish(new AppError(ErrorCode.PROVIDER_ERROR, `TTS failed: ${detail}`, 502));
        }
      });

      socket.on('error', (error) => {
        this.logger.error(`DashScope TTS socket error: ${error.message}`);
        finish(new AppError(ErrorCode.PROVIDER_ERROR, 'TTS socket error', 502));
      });
      socket.on('close', () => {
        finish(new AppError(ErrorCode.PROVIDER_ERROR, 'TTS socket closed before completion', 502));
      });
    });
  }
}

function estimateDuration(text: string): number {
  return Math.max(1000, Math.ceil(text.replace(/\s/g, '').length / 5) * 1000);
}
