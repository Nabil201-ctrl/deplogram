import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import { Observable, map } from 'rxjs';
import { Request } from 'express';

const PASSTHROUGH = Symbol.for('nairacloud.raw');

export function rawResponse<T>(data: T): T {
  if (data && typeof data === 'object') {
    (data as Record<symbol, boolean>)[PASSTHROUGH] = true;
  }
  return data;
}

@Injectable()
export class TransformInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const request = context.switchToHttp().getRequest<Request & { id?: string }>();
    return next.handle().pipe(
      map((data) => {
        if (data === undefined || data === null) {
          return { success: true, data: null, requestId: request.id };
        }
        if (typeof data === 'object' && (data as Record<symbol, boolean>)[PASSTHROUGH]) {
          return data;
        }
        if (typeof data === 'object' && 'success' in (data as object)) {
          return { ...(data as object), requestId: request.id };
        }
        if (Buffer.isBuffer(data) || typeof data === 'string') {
          return data;
        }
        const path = request.path ?? '';
        if (path === '/metrics' || path === '/docs' || path.startsWith('/docs/')) {
          return data;
        }
        return { success: true, data, requestId: request.id };
      }),
    );
  }
}
