import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { Request, Response } from 'express';
import { AppError } from '../types';

@Catch()
export class GlobalExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(GlobalExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request>();
    const requestId = (request as Request & { id?: string }).id;

    if (exception instanceof AppError) {
      if (exception.status >= 500) {
        captureToSentry(exception, request, requestId);
      }
      response.status(exception.status).json({
        success: false,
        error: {
          code: exception.code,
          message: exception.message,
          details: exception.details,
        },
        requestId,
      });
      return;
    }

    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      if (status >= 500) {
        captureToSentry(exception, request, requestId);
      }
      const payload = exception.getResponse();
      const message =
        typeof payload === 'string'
          ? payload
          : ((payload as { message?: string | string[] }).message ?? exception.message);
      const details = typeof payload === 'object' ? payload : undefined;
      response.status(status).json({
        success: false,
        error: {
          code: httpCodeToError(status),
          message: Array.isArray(message) ? message.join('; ') : message,
          details,
        },
        requestId,
      });
      return;
    }

    // Unhandled exception — forward to Sentry (SDK optional; no DSN = no-op).
    captureToSentry(exception, request, requestId);

    this.logger.error(
      exception instanceof Error ? exception.stack : String(exception),
      undefined,
      'UnhandledException',
    );
    response.status(HttpStatus.INTERNAL_SERVER_ERROR).json({
      success: false,
      error: {
        code: 'INTERNAL_ERROR',
        message: 'An unexpected error occurred',
      },
      requestId,
    });
  }
}

function captureToSentry(
  exception: unknown,
  request: Request,
  requestId: string | undefined,
): void {
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const Sentry = require('@sentry/node');
    if (Sentry.isInitialized()) {
      Sentry.captureException(exception, {
        extra: {
          requestId,
          url: request.url,
          method: request.method,
        },
      });
    }
  } catch {
    // Sentry not installed / not initialized — logging only.
  }
}

function httpCodeToError(status: number): string {
  switch (status) {
    case 400:
      return 'BAD_REQUEST';
    case 401:
      return 'UNAUTHORIZED';
    case 403:
      return 'FORBIDDEN';
    case 404:
      return 'NOT_FOUND';
    case 409:
      return 'CONFLICT';
    case 422:
      return 'UNPROCESSABLE';
    case 429:
      return 'RATE_LIMITED';
    default:
      return 'HTTP_ERROR';
  }
}
