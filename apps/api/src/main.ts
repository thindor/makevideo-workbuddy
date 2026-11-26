import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SwaggerModule, DocumentBuilder } from '@nestjs/swagger';
import cookieParser from 'cookie-parser';
import type { NextFunction, Request, Response } from 'express';
import { randomBytes } from 'node:crypto';
import { AppModule } from './app.module';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  const config = app.get(ConfigService);
  const secure = config.get<string>('NODE_ENV') === 'production';

  app.enableCors({
    origin: ['http://localhost:3000', 'http://127.0.0.1:3000'],
    credentials: true,
  });
  app.use(cookieParser());
  app.setGlobalPrefix('api/v1');
  app.use((req: Request, res: Response, next: NextFunction) => {
    const requestId = req.header('x-request-id') ?? randomBytes(8).toString('hex');
    res.setHeader('x-request-id', requestId);
    (req as Request & { requestId?: string }).requestId = requestId;
    next();
  });
  app.use((req: Request, res: Response, next: NextFunction) => {
    if (req.path.startsWith('/api/v1/webhooks')) {
      return next();
    }
    const isWrite = !['GET', 'HEAD', 'OPTIONS'].includes(req.method);
    const hasSession = Boolean(req.cookies?.['mv_session']);
    if (!req.cookies?.['mv_csrf']) {
      res.cookie('mv_csrf', randomBytes(16).toString('hex'), {
        httpOnly: false,
        secure,
        sameSite: 'lax',
        path: '/',
      });
    }
    if (!isWrite || !hasSession) {
      return next();
    }
    const cookieToken = req.cookies?.['mv_csrf'];
    const headerToken = req.header('x-csrf-token');
    if (!cookieToken || !headerToken || cookieToken !== headerToken) {
      return res.status(403).json({ code: 'CSRF_FAILED', message: 'CSRF token mismatch' });
    }
    return next();
  });
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      transform: true,
      forbidNonWhitelisted: true,
    }),
  );

  const swaggerConfig = new DocumentBuilder()
    .setTitle('公众号文章转视频 API')
    .setVersion('0.1.0')
    .addCookieAuth('mv_session')
    .build();
  SwaggerModule.setup('api/docs', app, SwaggerModule.createDocument(app, swaggerConfig));

  const port = config.get<number>('port') ?? 3001;
  await app.listen(port);
  console.log(`API listening on http://localhost:${port}/api/v1`);
}

void bootstrap();
