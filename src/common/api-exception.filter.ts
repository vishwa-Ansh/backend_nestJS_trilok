import { ArgumentsHost, Catch, ExceptionFilter, Logger } from '@nestjs/common';
import type { Request, Response } from 'express';
import { toPublicApiError } from './api-error.js';

@Catch()
export class ApiExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(ApiExceptionFilter.name);
  private lastDatabaseFailureLogAt = 0;
  private suppressedDatabaseFailures = 0;

  catch(error: unknown, host: ArgumentsHost) {
    const context = host.switchToHttp();
    const request = context.getRequest<Request>();
    const response = context.getResponse<Response>();
    const requestId = String(response.locals.requestId ?? 'unknown');
    const publicError = toPublicApiError(error, requestId);

    if (publicError.statusCode >= 500) {
      const path = request.originalUrl.split('?')[0];
      const diagnostic = error instanceof Error ? error.stack ?? error.message : String(error);
      const message = `${request.method} ${path} failed (requestId=${requestId}, code=${publicError.code})`;
      if (publicError.code === 'DATABASE_UNAVAILABLE') {
        const now = Date.now();
        if (now - this.lastDatabaseFailureLogAt < 30_000) {
          this.suppressedDatabaseFailures += 1;
        } else {
          const suppressed = this.suppressedDatabaseFailures;
          this.suppressedDatabaseFailures = 0;
          this.lastDatabaseFailureLogAt = now;
          this.logger.error(`${message}${suppressed ? ` (${suppressed} similar database failures suppressed)` : ''}`, diagnostic);
        }
      } else {
        this.logger.error(message, diagnostic);
      }
    }

    if (response.headersSent) {
      response.end();
      return;
    }

    response.status(publicError.statusCode).json({
      statusCode: publicError.statusCode,
      code: publicError.code,
      message: publicError.message,
      error: publicError.message,
      timestamp: publicError.timestamp,
      requestId: publicError.requestId,
      ...(publicError.details ? { details: publicError.details } : {}),
    });
  }
}
