import { fileURLToPath } from 'node:url';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import { installQueue, QUEUE_SCHEMA } from '../queue/queue';

const MIGRATIONS = fileURLToPath(new URL('../../../drizzle', import.meta.url));

/**
 * What the running app may do (least privilege). It may never change the structure, drop or truncate.
 * Safe to run again after every migration.
 */
function grants(role: string): string[] {
  return [
    `GRANT USAGE ON SCHEMA public, ${QUEUE_SCHEMA} TO ${role}`,
    `GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${role}`,
    `GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ${role}`,
    // Accounts are never deleted; history and money records are only added to or voided.
    `REVOKE DELETE ON users, orders, order_items, payments, refunds FROM ${role}`,
    `REVOKE UPDATE, DELETE ON audit_logs, order_status_history, request_events FROM ${role}`,
    // Report views are read only.
    `REVOKE INSERT, UPDATE, DELETE ON rpt_orders_daily, rpt_best_sellers, rpt_payments_summary, rpt_refunds_daily, rpt_sales_orders, rpt_attention, rpt_customer_totals, rpt_audit_log FROM ${role}`,
    `GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA ${QUEUE_SCHEMA} TO ${role}`,
    `GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA ${QUEUE_SCHEMA} TO ${role}`,
    `GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA ${QUEUE_SCHEMA} TO ${role}`,
    // The nightly backup reads the record of applied migrations too.
    `GRANT USAGE ON SCHEMA drizzle TO ${role}`,
    `GRANT SELECT ON ALL TABLES IN SCHEMA drizzle TO ${role}`,
    `GRANT SELECT ON ALL SEQUENCES IN SCHEMA drizzle TO ${role}`,
  ];
}

/** The role the app connects as, taken from DATABASE_URL. */
function roleOf(connectionString: string): string {
  // Poolers such as Supabase's add the project after a dot: `nat_app.<project>` is the role `nat_app`.
  const role = decodeURIComponent(new URL(connectionString).username).split('.')[0] ?? '';
  if (!/^[a-z_][a-z0-9_]*$/.test(role)) throw new Error('DATABASE_URL must name a simple lower-case role.');
  return role;
}

/** Applies the committed SQL migrations, installs the queue, then sets the app role's rights. */
export async function runMigrations(ownerUrl: string, appUrl: string): Promise<void> {
  const role = roleOf(appUrl);
  if (role === roleOf(ownerUrl)) {
    throw new Error('DATABASE_URL and DATABASE_MIGRATION_URL must use different roles.');
  }
  const client = new pg.Client({ connectionString: ownerUrl });
  await client.connect();
  try {
    // Two migration runs at once would collide.
    await client.query('SELECT pg_advisory_lock(7240315)');
    await migrate(drizzle(client), { migrationsFolder: MIGRATIONS });
    await installQueue(ownerUrl);
    await client.query('BEGIN');
    for (const statement of grants(role)) await client.query(statement);
    await client.query('COMMIT');
  } finally {
    await client.end();
  }
}
