import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';
import { defineConfig } from 'vitest/config';

// Tests run against the local test database described in .env.test (npm run env:init, db:setup).
const envFile = fileURLToPath(new URL('.env.test', import.meta.url));
const env = existsSync(envFile) ? (parseEnv(readFileSync(envFile, 'utf8')) as Record<string, string>) : {};

export default defineConfig({
  resolve: {
    alias: { '@nat/contracts': fileURLToPath(new URL('src/contracts', import.meta.url)) },
  },
  test: {
    include: ['test/**/*.test.ts'],
    env,
    globalSetup: ['test/global-setup.ts'],
    // One database is shared, so test files take turns.
    fileParallelism: false,
    testTimeout: 20_000,
    hookTimeout: 60_000,
    // Table definitions and shared types are declarations, so they are left out of the figures.
    coverage: {
      include: ['src/**/*.ts'],
      exclude: ['src/server.ts', 'src/worker.ts', 'src/contracts/**', 'src/core/db/schema/**'],
    },
  },
});
