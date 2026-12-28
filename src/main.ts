import 'dotenv/config';
import { NestFactory } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import cookieParser from 'cookie-parser';
import { randomUUID } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module.js';
import { ApiExceptionFilter } from './common/api-exception.filter.js';

async function bootstrap() {
  if (process.env.NODE_ENV === 'production') {
    const secret = process.env.JWT_SECRET ?? '';
    if (secret.length < 32) throw new Error('JWT_SECRET must contain at least 32 characters in production.');
    if (!(process.env.WEB_ORIGINS ?? process.env.WEB_ORIGIN)?.split(',').some((origin) => origin.trim())) {
      throw new Error('WEB_ORIGINS must include the deployed frontend origin in production.');
    }
  }

  const app = await NestFactory.create<NestExpressApplication>(AppModule, { bodyParser: false });
  app.useBodyParser('json', { limit: '12mb' });

  app.use((request: Request, response: Response, next: NextFunction) => {
    const requestId = randomUUID();
    response.locals.requestId = requestId;
    response.setHeader('X-Request-Id', requestId);
    next();
  });

  app.useGlobalFilters(new ApiExceptionFilter());

  app.setGlobalPrefix('api');
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );

  const configuredOrigins = (process.env.WEB_ORIGINS ?? process.env.WEB_ORIGIN ?? '')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
  const allowedOrigins = new Set(
    configuredOrigins.length > 0 ? configuredOrigins : ['http://localhost:3000'],
  );
  allowedOrigins.add('chrome-extension://ekmncepmhacnghlpeehkhgplpannppbh');
  app.use((request: Request, response: Response, next: NextFunction) => {
    const origin = request.headers.origin;
    if (origin && !allowedOrigins.has(origin)) {
      return response.status(403).json({
        statusCode: 403,
        code: 'ORIGIN_NOT_ALLOWED',
        message: 'Request origin is not allowed.',
        error: 'Request origin is not allowed.',
        timestamp: new Date().toISOString(),
        requestId: String(response.locals.requestId ?? 'unknown'),
      });
    }
    if (origin && allowedOrigins.has(origin)) {
      response.setHeader('Access-Control-Allow-Origin', origin);
      response.setHeader('Access-Control-Allow-Credentials', 'true');
      response.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS');
      response.setHeader(
        'Access-Control-Allow-Headers',
        request.headers['access-control-request-headers'] ?? 'Content-Type, Authorization',
      );
      response.setHeader('Vary', 'Origin');
    }

    if (request.method === 'OPTIONS') return response.status(204).end();
    next();
  });

  app.use(cookieParser());
  app.enableShutdownHooks();

  const port = Number(process.env.PORT ?? 4000);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('PORT must be a valid TCP port number');
  }

  await app.listen(port);
}

void bootstrap().catch((error: unknown) => {
  console.error('Failed to start Ugronith API:', error);
  process.exitCode = 1;
});
