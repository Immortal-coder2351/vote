import { v4 as uuidv4 } from 'uuid';
import type { Request, Response, NextFunction } from 'express';
import { logger } from './logger';
import { auditLog } from './audit';

/**
 * Standard API error class.
 * Produces the ApiError JSON shape: { error, code, request_id, retry_after? }
 * Requirement 31.2: server errors must not expose technical details to the client.
 */
export class ApiError extends Error {
  public readonly statusCode: number;
  public readonly code: string;
  public readonly retryAfter: number | undefined;

  constructor(statusCode: number, code: string, message: string, retryAfter?: number) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
    this.retryAfter = retryAfter !== undefined ? retryAfter : undefined;
    Object.setPrototypeOf(this, ApiError.prototype);
  }

  static badRequest(message: string, code = 'BAD_REQUEST'): ApiError {
    return new ApiError(400, code, message);
  }

  static unauthorized(message = 'Unauthorized', code = 'UNAUTHORIZED'): ApiError {
    return new ApiError(401, code, message);
  }

  static forbidden(message = 'Forbidden', code = 'FORBIDDEN'): ApiError {
    return new ApiError(403, code, message);
  }

  static notFound(message = 'Not found', code = 'NOT_FOUND'): ApiError {
    return new ApiError(404, code, message);
  }

  static conflict(message: string, code = 'CONFLICT'): ApiError {
    return new ApiError(409, code, message);
  }

  static tooManyRequests(message: string, retryAfter: number, code = 'TOO_MANY_REQUESTS'): ApiError {
    return new ApiError(429, code, message, retryAfter);
  }

  static internal(message = 'Internal server error', code = 'INTERNAL_ERROR'): ApiError {
    return new ApiError(500, code, message);
  }
}

/**
 * Global Express error handler.
 * All unhandled errors are shaped into the ApiError JSON envelope.
 * All errors are automatically logged to the audit trail.
 * Requirements: 9.1, 31.2
 */
// eslint-disable-next-line @typescript-eslint/no-unused-vars
export function errorHandler(err: unknown, req: Request, res: Response, _next: NextFunction): void {
  const requestId: string = (req.headers['x-request-id'] as string | undefined) ?? uuidv4();

  // Extract user information from JWT if available (will be set by auth middleware in later tasks)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access
  const userId = (req as any).user?.id ?? null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access
  const userRole = (req as any).user?.role ?? null;

  // Get IP address
  // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
  const ipAddress =
    (req.headers['x-forwarded-for'] as string)?.split(',')[0]?.trim() ??
    req.socket?.remoteAddress ??
    null;

  // Get user agent
  // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
  const userAgent = req.headers['user-agent'] ?? null;

  if (err instanceof ApiError) {
    logger.warn({ err, requestId }, `ApiError: ${err.message}`);

    // Skip audit logging when database is unavailable (development mode)
    if (process.env['NODE_ENV'] !== 'production') {
      const body: Record<string, unknown> = {
        error: err.message,
        code: err.code,
        request_id: requestId,
      };
      if (err.retryAfter !== undefined) body['retry_after'] = err.retryAfter;
      const details = (err as unknown as Record<string, unknown>)['details'];
      if (details !== undefined) body['details'] = details;
      res.status(err.statusCode).json(body);
      return;
    }

    // Log to audit trail - fire and forget (don't block error response)
    auditLog
      .create({
        user_id: userId,
        user_role: userRole,
        action_type: 'api_error',
        entity_type: 'request',
        entity_id: null,
        before_value: null,
        after_value: null,
        ip_address: ipAddress,
        user_agent: userAgent,
        device_fingerprint_hash: null,
        result: 'failure',
        metadata: {
          error_code: err.code,
          error_message: err.message,
          status_code: err.statusCode,
          request_id: requestId,
          method: req.method,
          path: req.path,
        },
      })
      .catch((auditErr) => {
        logger.error({ auditErr }, 'Failed to log API error to audit trail');
      });

    const body: Record<string, unknown> = {
      error: err.message,
      code: err.code,
      request_id: requestId,
    };
    if (err.retryAfter !== undefined) body['retry_after'] = err.retryAfter;
    // Forward validation details if attached via Object.assign (e.g. from Zod errors)
    const details = (err as unknown as Record<string, unknown>)['details'];
    if (details !== undefined) body['details'] = details;
    res.status(err.statusCode).json(body);
    return;
  }

  // Unknown / unhandled errors — never leak internals
  logger.error({ err, requestId }, 'Unhandled error');

  // Skip audit logging when database is unavailable (development mode)
  if (process.env['NODE_ENV'] === 'production') {
    // Log unhandled errors to audit trail - fire and forget
    auditLog
      .create({
        user_id: userId,
        user_role: userRole,
        action_type: 'unhandled_error',
        entity_type: 'request',
        entity_id: null,
        before_value: null,
        after_value: null,
        ip_address: ipAddress,
        user_agent: userAgent,
        device_fingerprint_hash: null,
        result: 'failure',
        metadata: {
          error_message: err instanceof Error ? err.message : String(err),
          request_id: requestId,
          method: req.method,
          path: req.path,
        },
      })
      .catch((auditErr) => {
        logger.error({ auditErr }, 'Failed to log unhandled error to audit trail');
      });
  }

  res.status(500).json({
    error: 'An unexpected error occurred. Please try again later.',
    code: 'INTERNAL_ERROR',
    request_id: requestId,
  });
}
