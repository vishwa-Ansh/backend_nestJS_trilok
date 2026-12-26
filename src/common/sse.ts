import { Logger } from '@nestjs/common';
import type { Response } from 'express';
import { toPublicApiError } from './api-error.js';

const logger = new Logger('SseError');

export async function writeSse(response: Response, value: unknown) {
  if (response.destroyed || response.writableEnded) return;
  const payload = value === '[DONE]' ? '[DONE]' : JSON.stringify(value);
  if (response.write(`data: ${payload}\n\n`)) return;

  await new Promise<void>((resolve, reject) => {
    const cleanup = () => {
      response.removeListener('drain', onDrain);
      response.removeListener('close', onClose);
      response.removeListener('error', onError);
    };
    const finish = () => { cleanup(); resolve(); };
    const onDrain = () => finish();
    const onClose = () => finish();
    const onError = (error: Error) => { cleanup(); reject(error); };
    response.once('drain', onDrain);
    response.once('close', onClose);
    response.once('error', onError);
    if (response.destroyed || response.writableEnded) finish();
  });
}

export async function writeSseError(response: Response, error: unknown) {
  const requestId = String(response.locals?.requestId ?? 'unknown');
  const publicError = toPublicApiError(error, requestId);
  if (publicError.statusCode >= 500) {
    logger.error(`Stream failed (requestId=${requestId}, code=${publicError.code})`, error instanceof Error ? error.stack : String(error));
  }
  await writeSse(response, {
    type: 'error',
    code: publicError.code,
    message: publicError.message,
    error: publicError.message,
    timestamp: publicError.timestamp,
    requestId,
  });
}
