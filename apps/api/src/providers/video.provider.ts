import { Injectable } from '@nestjs/common';
import { AppError, ErrorCode } from '../common/errors';

export interface VideoShotInput {
  prompt: string;
  aspectRatio: '9:16' | '16:9';
  durationSec: number;
  referenceImageKey?: string;
}

@Injectable()
export class VideoProvider {
  async submit(_input: VideoShotInput): Promise<never> {
    throw new AppError(
      ErrorCode.NOT_IMPLEMENTED,
      'Video provider is not configured. Enable a tested video model in admin settings first.',
      501,
    );
  }
}
