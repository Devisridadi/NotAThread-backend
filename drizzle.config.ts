import { defineConfig } from 'drizzle-kit';

// Used only to generate SQL from the table definitions (`npm run db:generate`). Applying migrations
// is done by `npm run db:migrate`.
export default defineConfig({
  dialect: 'postgresql',
  schema: './src/core/db/schema/*.schema.ts',
  out: './drizzle',
});
