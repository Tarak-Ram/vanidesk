import { Logger } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { metrics } from './metrics';

const log = new Logger('Http');
/** A request slower than this is logged even when it succeeded. */
const SLOW_MS = 1000;

/**
 * Counts every request, and logs the ones worth reading: failures (4xx warn, 5xx error),
 * writes, and slow requests. Plain reads that work are not logged, because the dashboard
 * polls. The query string is left out, since it can hold tokens.
 */
export function accessLog(req: Request, res: Response, next: NextFunction) {
  const start = Date.now();
  res.on('finish', () => {
    const ms = Date.now() - start;
    metrics.request(res.statusCode);
    const line = `${req.method} ${req.originalUrl.split('?')[0]} ${res.statusCode} ${ms}ms`;
    if (res.statusCode >= 500) log.error(line);
    else if (res.statusCode >= 400) log.warn(line);
    else if (req.method !== 'GET' || ms >= SLOW_MS) log.log(line);
  });
  next();
}
