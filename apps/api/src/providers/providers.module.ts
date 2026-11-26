import { Module } from '@nestjs/common';
import { TextProvider } from './text.provider';
import { TtsProvider } from './tts.provider';
import { StorageProvider } from './storage.provider';
import { VideoProvider } from './video.provider';
import { ModelRouterService } from './model-router.service';

@Module({
  providers: [TextProvider, TtsProvider, StorageProvider, VideoProvider, ModelRouterService],
  exports: [TextProvider, TtsProvider, StorageProvider, VideoProvider, ModelRouterService],
})
export class ProvidersModule {}
