/** The queue worker (D3): sends queued emails and does the daily clean-up. Run beside the API. */
import { buildServices } from './composition-root';
import { loadEnvOrExit, onShutdown } from './core/config/start';
import { describeError } from './core/logger/logger';

const env = loadEnvOrExit();
const services = buildServices(env, 'worker');

try {
  await services.queue.start();
  await services.startJobs();
} catch (error) {
  services.logger.error({ error: describeError(error) }, 'the worker could not start');
  process.exit(1);
}

services.logger.info('Worker is running.');
onShutdown(services.logger, () => services.close());
