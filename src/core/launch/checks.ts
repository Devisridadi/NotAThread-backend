/** What can be checked by a program before launch. The rest is in docs/launch.md. */
import type { Client } from 'pg';
import type { Env } from '../config/env';

export interface LaunchCheck {
  level: 'stop' | 'warn';
  ok: boolean;
  text: string;
}

const publicAddress = (value: string) => {
  const url = new URL(value);
  return url.protocol === 'https:' && !['localhost', '127.0.0.1'].includes(url.hostname);
};
const HOUR = 60 * 60 * 1000;

export async function launchChecks(env: Env, client: Client, lastBackup: Date | null, now = new Date()): Promise<LaunchCheck[]> {
  const count = async (query: string) => Number((await client.query<{ count: string }>(query)).rows[0]!.count);
  const settings = ((await client.query<{ value: Record<string, unknown> }>("SELECT value FROM site_settings WHERE key = 'shop'")).rows[0]?.value ?? {}) as {
    paymentInstructions?: string;
    email?: string | null;
    phoneE164?: string | null;
    whatsappE164?: string | null;
    adminNotifyEmail?: string | null;
  };
  const samples = await count(
    `SELECT (SELECT count(*) FROM products WHERE is_sample) + (SELECT count(*) FROM service_areas WHERE is_sample)
       + (SELECT count(*) FROM promotions WHERE is_sample) AS count`,
  );
  const check = (level: LaunchCheck['level'], ok: boolean, text: string): LaunchCheck => ({ level, ok, text });

  return [
    check('stop', env.NODE_ENV === 'production', 'NODE_ENV is production'),
    check('stop', publicAddress(env.APP_BASE_URL) && publicAddress(env.ADMIN_BASE_URL), 'APP_BASE_URL and ADMIN_BASE_URL are public https addresses'),
    check('stop', Boolean(env.SMTP_HOST), 'Real email is set up (SMTP_HOST)'),
    check('stop', !env.EMAIL_FROM.includes('localhost'), 'EMAIL_FROM uses your domain'),
    check('stop', env.STORAGE_DRIVER === 'r2', 'Pictures and backups are kept in R2 (STORAGE_DRIVER=r2)'),
    check('stop', env.STORAGE_DRIVER !== 'r2' || env.PUBLIC_ASSET_BASE_URL.startsWith('https://'), 'PUBLIC_ASSET_BASE_URL is the public address of the pictures'),
    check('warn', Boolean(env.WEB_REVALIDATE_URL), 'The website is told at once about changes (WEB_REVALIDATE_URL, REVALIDATE_SECRET)'),
    check('warn', Boolean(env.GOOGLE_CLIENT_ID), 'Google sign-in is set up'),
    check('stop', env.BACKUP_ENABLED, 'Nightly backups are on (BACKUP_ENABLED)'),
    check('stop', lastBackup !== null && now.getTime() - lastBackup.getTime() < 26 * HOUR, 'A backup from the last 26 hours exists'),
    check('stop', samples === 0, `Sample products, PIN codes and offers are removed (${samples} left: npm run db:seed -- --remove)`),
    check('stop', (await count("SELECT count(*) FROM products WHERE status = 'published' AND NOT is_sample")) > 0, 'At least one real product is published'),
    check('warn', (await count('SELECT count(*) FROM service_areas WHERE NOT is_sample')) > 0, 'Your own local PIN codes and delivery charges are entered'),
    check('stop', (await count("SELECT count(*) FROM users WHERE role = 'admin' AND status = 'active'")) > 0, 'An active admin account exists'),
    check('stop', (await count("SELECT count(*) FROM users WHERE status = 'active' AND email::text ~* '@(example\\.(com|org|net)|test\\.)'")) === 0, 'No active test accounts (example.com addresses)'),
    check('stop', Boolean(settings.paymentInstructions?.trim()), 'How to pay you is written (Admin, Settings)'),
    check('stop', Boolean(settings.email), 'A business email is shown to customers (Admin, Settings)'),
    check('stop', Boolean(settings.phoneE164 || settings.whatsappE164), 'A business phone or WhatsApp number is shown (Admin, Settings)'),
    check('warn', Boolean(settings.adminNotifyEmail || env.ADMIN_NOTIFY_EMAIL), 'Shop alerts have an address'),
    check('warn', (await count("SELECT count(*) FROM content_blocks")) > 0, 'Your own page words and pictures are saved (Admin, Content)'),
    check('warn', (await count("SELECT count(*) FROM email_deliveries WHERE status = 'failed'")) === 0, 'No failed emails are waiting (Admin, Email log)'),
  ];
}
