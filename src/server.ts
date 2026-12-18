import { buildServices } from './composition-root';
import { loadEnvOrExit, onShutdown } from './core/config/start';
import { describeError } from './core/logger/logger';

const env = loadEnvOrExit();
const services = buildServices(env, 'api');

try {
  await services.queue.start();
  if (env.RUN_JOBS_IN_API) await services.startJobs();
} catch (error) {
  services.logger.error(
    { error: describeError(error) },
    'the database or job queue is not ready: start PostgreSQL (npm run pg:start) and run npm run db:migrate',
  );
  process.exit(1);
}

const server = services.app().listen(env.PORT, (error) => {
  if (error) throw error;
  services.logger.info(`API listening on http://localhost:${env.PORT}/api/v1/health`);
});

onShutdown(services.logger, async () => {
  await new Promise<void>((done) => server.close(() => done()));
  await services.close();
});
