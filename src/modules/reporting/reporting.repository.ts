/** Reads the `rpt_*` views and nothing else (ARCHITECTURE.md 0.11). Each view is defined by a migration. */
import { sql, type SQL } from 'drizzle-orm';
import type { Db } from '../../core/db/database';

export interface Filter {
  from?: string;
  to?: string;
  type?: string;
}

const where = (filter: Filter, typed = true): SQL => {
  const parts: SQL[] = [sql`true`];
  if (filter.from) parts.push(sql`day >= ${filter.from}::date`);
  if (filter.to) parts.push(sql`day <= ${filter.to}::date`);
  if (typed && filter.type) parts.push(sql`type = ${filter.type}`);
  return sql.join(parts, sql` and `);
};

const rows = async <T>(db: Db, query: SQL): Promise<T[]> => (await db.execute(query)).rows as T[];

export const ordersByStatus = (db: Db, filter: Filter) =>
  rows<{ status: string; orders: number; gross: string; discount: string; total: string; outstanding: string }>(
    db,
    sql`select status, sum(order_count)::int as orders, sum(gross_paise) as gross, sum(discount_paise) as discount,
               sum(total_paise) as total, sum(outstanding_paise) as outstanding
        from rpt_orders_daily where ${where(filter)} group by status`,
  );

export const monthly = (db: Db, filter: Filter) =>
  rows<{ month: string; orders: number; total: string }>(
    db,
    sql`select to_char(day, 'YYYY-MM') as month, sum(order_count)::int as orders, sum(total_paise) as total
        from rpt_orders_daily where ${where(filter)} and status <> 'cancelled' group by 1 order by 1`,
  );

export const collected = (db: Db, filter: Filter) =>
  rows<{ method: string; amount: string }>(db, sql`select method, sum(amount_paise) as amount from rpt_payments_summary where ${where(filter)} group by method order by 2 desc`);

export const refunded = (db: Db, filter: Filter) => rows<{ amount: string | null }>(db, sql`select sum(amount_paise) as amount from rpt_refunds_daily where ${where(filter)}`);

export const bestSellers = (db: Db, filter: Filter, limit: number) =>
  rows<{ product: string; quantity: number; revenue: string }>(
    db,
    sql`select product_name as product, sum(quantity)::int as quantity, sum(revenue_paise) as revenue
        from rpt_best_sellers where ${where(filter)} group by product_name order by 3 desc, 1 limit ${limit}`,
  );

export const salesOrders = (db: Db, filter: Filter, limit: number) =>
  rows<{ ref: string; placed_at: Date; type: string; status: string; discount_paise: number; total_paise: number; paid_paise: number; refunded_paise: number; outstanding_paise: number; items: string }>(
    db,
    sql`select * from rpt_sales_orders where ${where(filter)} order by placed_at desc limit ${limit}`,
  );

export const attention = async (db: Db) => (await rows<Record<string, number>>(db, sql`select * from rpt_attention`))[0]!;

export const customerTotals = (db: Db) =>
  rows<{ user_id: string; orders: number; spent_paise: string; due_paise: string; requests: number }>(db, sql`select * from rpt_customer_totals`);

export async function auditLog(db: Db, filter: { entityType?: string; actor?: string; from?: string; to?: string }, page: number, pageSize: number) {
  const parts: SQL[] = [sql`true`];
  if (filter.entityType) parts.push(sql`entity_type = ${filter.entityType}`);
  if (filter.actor) parts.push(sql`actor_user_id = ${filter.actor}`);
  if (filter.from) parts.push(sql`day >= ${filter.from}::date`);
  if (filter.to) parts.push(sql`day <= ${filter.to}::date`);
  const condition = sql.join(parts, sql` and `);
  const found = await rows<{ id: string; created_at: Date; actor: string; action: string; target: string; reason: string | null; source: string | null }>(
    db,
    sql`select id, created_at, actor, action, target, reason, source from rpt_audit_log where ${condition}
        order by created_at desc, id desc limit ${pageSize} offset ${(page - 1) * pageSize}`,
  );
  const [counted] = await rows<{ total: number }>(db, sql`select count(*)::int as total from rpt_audit_log where ${condition}`);
  return { rows: found, total: counted?.total ?? 0 };
}
