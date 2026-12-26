import { HttpException } from '@nestjs/common';

export type PublicApiError = {
  statusCode: number;
  code: string;
  message: string;
  timestamp: string;
  requestId: string;
  details?: string[];
};

const STATUS_CODES: Record<number, string> = {
  400: 'VALIDATION_ERROR',
  401: 'UNAUTHORIZED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  409: 'CONFLICT',
  413: 'PAYLOAD_TOO_LARGE',
  429: 'RATE_LIMITED',
  502: 'UPSTREAM_ERROR',
  503: 'SERVICE_UNAVAILABLE',
  504: 'UPSTREAM_TIMEOUT',
};

export function toPublicApiError(error: unknown, requestId: string): PublicApiError {
  const databaseUnavailable = isDatabaseConnectionFailure(error);
  const statusCode = databaseUnavailable ? 503 : error instanceof HttpException ? error.getStatus() : 500;
  const code = databaseUnavailable ? 'DATABASE_UNAVAILABLE' : STATUS_CODES[statusCode] ?? (statusCode >= 500 ? 'INTERNAL_ERROR' : 'REQUEST_ERROR');
  let message = statusCode >= 500 ? 'The service could not complete this request. Please try again.' : 'The request could not be completed.';
  let details: string[] | undefined;

  if (error instanceof HttpException && statusCode < 500) {
    const body = error.getResponse();
    if (typeof body === 'string') message = body;
    else if (body && typeof body === 'object') {
      const value = body as { message?: unknown; error?: unknown };
      if (typeof value.message === 'string') message = value.message;
      else if (Array.isArray(value.message)) {
        details = value.message.filter((item): item is string => typeof item === 'string').slice(0, 10);
        message = 'Request validation failed.';
      } else if (typeof value.error === 'string') message = value.error;
    }
  }

  return {
    statusCode,
    code,
    message,
    timestamp: new Date().toISOString(),
    requestId,
    ...(details?.length ? { details } : {}),
  };
}

function isDatabaseConnectionFailure(error: unknown) {
  const seen = new Set<unknown>();
  let current: unknown = error;
  for (let depth = 0; depth < 8 && current && !seen.has(current); depth += 1) {
    if (typeof current !== 'object') return false;
    seen.add(current);
    const value = current as { name?: unknown; kind?: unknown; code?: unknown; cause?: unknown };
    if (value.kind === 'sql_connection' || value.name === 'SqlConnectionError') return true;
    if (typeof value.code === 'string' && ['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'EHOSTUNREACH', 'ENETUNREACH'].includes(value.code)) return true;
    current = value.cause;
  }
  return false;
}
