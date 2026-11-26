import { Controller, Get } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiTags } from '@nestjs/swagger';

@ApiTags('health')
@Controller('health')
export class HealthController {
  constructor(private readonly config: ConfigService) {}

  @Get()
  check() {
    const has = (value: string | undefined) => Boolean(value && value.length > 0);
    return {
      status: 'ok',
      time: new Date().toISOString(),
      providers: {
        deepseek: has(this.config.get<string>('deepseek.apiKey')),
        dashscope: has(this.config.get<string>('dashscope.apiKey')),
        oss: has(this.config.get<string>('oss.accessKeyId')),
      },
    };
  }
}
