import { buildApp } from './composition-root';
import { loadEnv } from './core/config/env';

const env = loadEnv();

buildApp().listen(env.PORT, (error) => {
  if (error) throw error;
  console.log(`API listening on http://localhost:${env.PORT}/api/v1/health`);
});
