// Applies the migrations. Usage: npm run db:migrate   (npm run db:migrate:test for the test database)
import { loadEnv } from '../src/core/config/env';
import { runMigrations } from '../src/core/db/migrate';
import { runScript } from './run-script';

await runScript(async () => {
  const env = loadEnv();
  if (!env.DATABASE_MIGRATION_URL) throw new Error('Set DATABASE_MIGRATION_URL (the owner role) to run migrations.');
  await runMigrations(env.DATABASE_MIGRATION_URL, env.DATABASE_URL);
  console.log(`Migrations applied to ${new URL(env.DATABASE_URL).pathname.slice(1)}.`);
});
