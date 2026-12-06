import { Logger } from '@nestjs/common';
import { metrics } from './metrics';

/**
 * Logs what would otherwise vanish. A rejected promise nobody handled is logged and counted,
 * and the server keeps running. An uncaught exception leaves the process in an unknown
 * state, so it is logged, the data is saved, and the process exits for the host to restart.
 */
export function installProcessHandlers(proc: Pick<NodeJS.Process, 'on' | 'exit'>, store: { flush(): void }) {
  const log = new Logger('Process');
  proc.on('unhandledRejection', (reason: unknown) => {
    metrics.count('unhandled_rejection');
    log.error(`Unhandled rejection: ${reason}`, reason instanceof Error ? reason.stack : undefined);
  });
  proc.on('uncaughtException', (err: Error) => {
    metrics.count('uncaught_exception');
    log.error(`Uncaught exception, shutting down: ${err}`, err?.stack);
    try {
      store.flush();
    } catch {
      /* already logged by the store */
    }
    proc.exit(1);
  });
}
