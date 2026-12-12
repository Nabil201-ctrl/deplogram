import { ArgumentsHost, Catch, ExceptionFilter, HttpException, Logger } from '@nestjs/common';
import type { Request, Response } from 'express';

@Catch()
export class HttpExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(HttpExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const req = ctx.getRequest<Request>();
    const res = ctx.getResponse<Response>();
    if (res.headersSent) {
      res.end();
      return;
    }
    const status = exception instanceof HttpException ? exception.getStatus() : 500;
    if (status >= 500) {
      const stack = exception instanceof Error ? exception.stack : undefined;
      this.logger.error(`${req.method} ${String(req.route?.path ?? '')} returned ${status}`, stack);
    }
    const response = exception instanceof HttpException ? exception.getResponse() : null;
    const details = response && typeof response === 'object' ? response : {};
    res.status(status).json({
      ...details,
      statusCode: status,
      timestamp: new Date().toISOString(),
      message: status >= 500
        ? 'Internal server error'
        : 'message' in details ? details.message : response,
    });
  }
}
