import { describeError, type Logger } from '../logger/logger';
import { EnvError, loadEnv, type Env } from './env';

/** The settings, or a clear message and an exit when they are wrong. */
export function loadEnvOrExit(): Env {
  try {
    return loadEnv();
  } catch (error) {
    console.error(error instanceof EnvError ? error.message : 'The settings could not be read.');
    process.exit(1);
  }
}

/** On Ctrl+C or a stop signal: finish what is running, close connections, then exit. */
export function onShutdown(logger: Logger, close: () => Promise<void>): void {
  let closing = false;
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.on(signal, () => {
      if (closing) return;
      closing = true;
      setTimeout(() => process.exit(1), 15_000).unref();
      close()
        .then(() => process.exit(0))
        .catch((error) => {
          logger.error({ error: describeError(error) }, 'shutdown failed');
          process.exit(1);
        });
    });
  }
}
