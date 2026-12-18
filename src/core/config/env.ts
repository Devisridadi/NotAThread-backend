import { z } from 'zod';

/** Add every new variable here, in .env.example and in ARCHITECTURE.md 0.10. */

const url = z.string().url();
const secret = z.string().min(32, 'must be at least 32 characters');
const positive = z.coerce.number().int().positive();
const flag = z.enum(['true', 'false']).transform((value) => value === 'true');

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: positive.default(4000),
  APP_BASE_URL: url.default('http://localhost:3000'),
  ADMIN_BASE_URL: url.default('http://localhost:3002'),
  /** Which proxies may state the visitor's address: a number of hops, "false", or Express presets. */
  TRUST_PROXY: z.string().default('loopback'),

  DATABASE_URL: url,
  /** The owner role. Only `db:migrate` needs it; the running API and worker never do. */
  DATABASE_MIGRATION_URL: url.optional(),
  DATABASE_POOL_MAX: positive.default(10),

  SESSION_SECRET: secret,
  CSRF_SECRET: secret,
  SESSION_TTL_CUSTOMER_DAYS: positive.max(90).default(30),
  SESSION_IDLE_ADMIN_MINUTES: positive.max(480).default(480),
  SESSION_ABSOLUTE_ADMIN_HOURS: positive.max(24).default(24),

  GOOGLE_CLIENT_ID: z.string().optional(),
  GOOGLE_CLIENT_SECRET: z.string().optional(),
  GOOGLE_REDIRECT_URI: url.optional(),

  SMTP_HOST: z.string().optional(),
  SMTP_PORT: positive.default(587),
  SMTP_SECURE: flag.default(false),
  SMTP_USER: z.string().optional(),
  SMTP_PASS: z.string().optional(),
  EMAIL_FROM: z.string().default('Not a Thread <no-reply@localhost>'),
  /** Without SMTP_HOST, outside production: write emails to files, or print them. */
  EMAIL_DEV_MODE: z.enum(['file', 'console']).default('file'),
  EMAIL_DEV_DIR: z.string().default('.local/emails'),

  /** Receives the shop's own alerts, such as a new order. Without it only the customer is emailed. */
  ADMIN_NOTIFY_EMAIL: z.string().email().optional(),

  /** Where the API asks `web` to refresh cached pages, and the shared secret for that call. */
  WEB_REVALIDATE_URL: url.optional(),
  REVALIDATE_SECRET: secret.optional(),

  /** `local` keeps files in STORAGE_LOCAL_DIR; `r2` uses the S3_* settings. */
  STORAGE_DRIVER: z.enum(['local', 'r2']).default('local'),
  STORAGE_LOCAL_DIR: z.string().default('.local/storage'),
  S3_ENDPOINT: url.optional(),
  S3_REGION: z.string().default('auto'),
  /** Path-style addresses: needed by Supabase Storage and MinIO, not by Cloudflare R2. */
  S3_FORCE_PATH_STYLE: flag.default(false),
  S3_ACCESS_KEY_ID: z.string().optional(),
  S3_SECRET_ACCESS_KEY: z.string().optional(),
  S3_BUCKET_PUBLIC: z.string().optional(),
  S3_BUCKET_PRIVATE: z.string().optional(),
  UPLOAD_MAX_BYTES: positive.max(20 * 1024 * 1024).default(5 * 1024 * 1024),

  /** Where public pictures are served from. Relative means the API's own `/api/v1/assets` path. */
  PUBLIC_ASSET_BASE_URL: z.string().default('/api/v1/assets'),

  /** Run the background jobs inside the API process: for hosts with no separate worker (free plans). */
  RUN_JOBS_IN_API: flag.default(false),

  /** The worker's nightly database backup into the private file store (docs/backups.md). */
  BACKUP_ENABLED: flag.default(true),
  /** The folder of pg_dump and pg_restore, when they are not on the PATH. */
  PG_BIN_DIR: z.string().optional(),

  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error', 'silent']).default('info'),
});

export type Env = z.infer<typeof schema> & { GOOGLE_REDIRECT_URI: string };

/** A deployed server must be told these; the local defaults would be wrong or unsafe there. */
const REQUIRED_IN_PRODUCTION = ['APP_BASE_URL', 'ADMIN_BASE_URL', 'TRUST_PROXY'] as const;

export class EnvError extends Error {}

/** Reads and checks the settings. An empty value counts as not set. Values are never repeated in errors. */
export function loadEnv(source: Record<string, string | undefined> = process.env): Env {
  const present = Object.fromEntries(Object.entries(source).filter(([, value]) => value !== undefined && value !== ''));
  const parsed = schema.safeParse(present);
  const problems = parsed.success
    ? []
    : parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`);

  if (present.NODE_ENV === 'production') {
    for (const name of REQUIRED_IN_PRODUCTION) if (!present[name]) problems.push(`${name}: required in production`);
  }
  if (Boolean(present.GOOGLE_CLIENT_ID) !== Boolean(present.GOOGLE_CLIENT_SECRET)) {
    problems.push('GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET: set both, or neither');
  }
  if (Boolean(present.WEB_REVALIDATE_URL) !== Boolean(present.REVALIDATE_SECRET)) {
    problems.push('WEB_REVALIDATE_URL and REVALIDATE_SECRET: set both, or neither');
  }
  if (present.STORAGE_DRIVER === 'r2') {
    for (const name of ['S3_ENDPOINT', 'S3_ACCESS_KEY_ID', 'S3_SECRET_ACCESS_KEY', 'S3_BUCKET_PUBLIC', 'S3_BUCKET_PRIVATE'] as const) {
      if (!present[name]) problems.push(`${name}: required when STORAGE_DRIVER=r2`);
    }
  }
  if (!parsed.success || problems.length > 0) throw new EnvError(`Invalid settings:\n  ${problems.join('\n  ')}`);

  return {
    ...parsed.data,
    GOOGLE_REDIRECT_URI:
      parsed.data.GOOGLE_REDIRECT_URI ?? new URL('/api/v1/auth/google/callback', parsed.data.APP_BASE_URL).toString(),
  };
}
