import { BadRequestException, BadGatewayException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { toPublicApiError } from './api-error.js';

describe('toPublicApiError', () => {
  it('preserves safe client validation messages and assigns a request id', () => {
    const result = toPublicApiError(new BadRequestException({ message: ['email must be valid'] }), 'request-123');

    expect(result).toMatchObject({
      statusCode: 400,
      code: 'VALIDATION_ERROR',
      message: 'Request validation failed.',
      details: ['email must be valid'],
      requestId: 'request-123',
    });
    expect(Number.isNaN(Date.parse(result.timestamp))).toBe(false);
  });

  it('does not expose upstream diagnostic messages for server errors', () => {
    const result = toPublicApiError(new BadGatewayException('provider leaked internal token detail'), 'request-456');

    expect(result).toMatchObject({
      statusCode: 502,
      code: 'UPSTREAM_ERROR',
      message: 'The service could not complete this request. Please try again.',
      requestId: 'request-456',
    });
    expect(JSON.stringify(result)).not.toContain('provider leaked internal token detail');
  });
});
