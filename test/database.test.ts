/** The rules the database itself enforces (ARCHITECTURE.md 2.4). */
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createHarness, customer, type Harness } from './helpers';

let harness: Harness;
let app: pg.Client;
beforeAll(async () => {
  harness = await createHarness();
  app = new pg.Client({ connectionString: harness.env.DATABASE_URL });
  await app.connect();
});
beforeEach(() => harness.reset());
afterAll(async () => {
  await app.end();
  await harness.close();
});

/** A customer, a request and a quotation, for the rules that hang on them. */
async function quoted() {
  const { user } = await customer(harness);
  const [request] = await harness.sql<{ id: string; ref: string }>(
    `INSERT INTO custom_requests (kind, user_id, description, contact_phone_e164)
     VALUES ('custom', $1, 'A portrait', '+919000000001') RETURNING id, ref`,
    [user.id],
  );
  const [quotation] = await harness.sql<{ id: string }>(
    `INSERT INTO quotation_versions (request_id, version, amount_paise, description, created_by_admin_id)
     VALUES ($1, 1, 1000, 'Offer', $2) RETURNING id`,
    [request!.id, user.id],
  );
  return { user, request: request!, quotation: quotation! };
}

describe('the app database role', () => {
  it.each([
    'DROP TABLE users',
    'TRUNCATE users',
    'CREATE TABLE intruder (id int)',
    'ALTER TABLE users ADD COLUMN extra text',
    'DELETE FROM users',
    'DELETE FROM audit_logs',
    "UPDATE audit_logs SET action = 'x'",
    'DELETE FROM payments',
    'DELETE FROM order_status_history',
    'DROP SCHEMA pgboss CASCADE',
  ])('may not: %s', async (statement) => {
    await expect(app.query(statement)).rejects.toMatchObject({ code: expect.stringMatching(/^(42501|42P01)$/) });
  });

  it('may add and read audit rows, and even the owner may not change them', async () => {
    await app.query("INSERT INTO audit_logs (actor_role, action, entity_type) VALUES ('system', 'a', 'b')");
    expect((await app.query('SELECT 1 FROM audit_logs')).rowCount).toBe(1);
    await expect(harness.sql('DELETE FROM audit_logs')).rejects.toThrow(/cannot be changed/);
    await expect(harness.sql("UPDATE audit_logs SET action = 'c'")).rejects.toThrow(/cannot be changed/);
  });
});

describe('table rules', () => {
  it('numbers requests and orders from sequences', async () => {
    const { request } = await quoted();
    expect(request.ref).toBe('NAT-CUS-000001');
    const [row] = await harness.sql<{ a: string; b: string }>('SELECT next_order_ref() a, next_order_ref() b');
    expect(row).toEqual({ a: 'NAT-ORD-000001', b: 'NAT-ORD-000002' });
    await harness.sql("SELECT setval('order_ref_seq', 12345678)");
    const [long] = await harness.sql<{ a: string }>('SELECT next_order_ref() a');
    expect(long!.a).toBe('NAT-ORD-12345679');
  });

  it('makes time-ordered version 7 ids', async () => {
    const rows = await harness.sql<{ id: string }>(
      'SELECT uuid_generate_v7() AS id UNION ALL SELECT uuid_generate_v7() FROM pg_sleep(0.01)',
    );
    expect(rows[0]!.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-/);
    expect(rows[0]!.id < rows[1]!.id).toBe(true);
    expect(Math.abs(parseInt(rows[0]!.id.replace(/-/g, '').slice(0, 12), 16) - Date.now())).toBeLessThan(60_000);
  });

  it('freezes a quotation once it is sent', async () => {
    const { quotation } = await quoted();
    await harness.sql('UPDATE quotation_versions SET amount_paise = 1200 WHERE id = $1', [quotation.id]);
    await harness.sql("UPDATE quotation_versions SET status = 'sent', sent_at = now() WHERE id = $1", [quotation.id]);
    for (const change of ['amount_paise = 1', "description = 'x'", 'valid_until = now()', "status = 'draft'"]) {
      await expect(harness.sql(`UPDATE quotation_versions SET ${change} WHERE id = $1`, [quotation.id])).rejects.toThrow(
        /cannot be edited/,
      );
    }
    await expect(harness.sql('DELETE FROM quotation_versions')).rejects.toThrow(/cannot be removed/);
    await harness.sql("UPDATE quotation_versions SET status = 'accepted', responded_at = now() WHERE id = $1", [
      quotation.id,
    ]);
  });

  it('keeps money, stock and links consistent', async () => {
    const { user, request, quotation } = await quoted();
    const order = (extra: string) =>
      harness.sql(
        `INSERT INTO orders (user_id, address_snapshot, subtotal_paise, total_paise, pricing_snapshot ${extra ? `, ${extra.split('|')[0]}` : ''})
         VALUES ('${user.id}', '{}', 1000, 1000, '{}' ${extra ? `, ${extra.split('|')[1]}` : ''})`,
      );
    await order('');
    await expect(order('discount_paise|100')).rejects.toThrow(/orders_money_check/);
    await expect(order("type|'custom'")).rejects.toThrow(/orders_custom_link_check/);
    await order(
      `type, ref, custom_request_id, quotation_version_id|'custom', '${request.ref}', '${request.id}', '${quotation.id}'`,
    );
    await expect(
      harness.sql(
        `INSERT INTO payments (order_id, user_id, kind, method, amount_paise, received_at, recorded_by)
         SELECT id, user_id, 'advance', 'cash', 0, now(), user_id FROM orders LIMIT 1`,
      ),
    ).rejects.toThrow(/payments_amount_check/);
    await expect(
      harness.sql(
        "INSERT INTO inventory_items (variant_id, quantity_on_hand) VALUES (uuid_generate_v7(), -1)",
      ),
    ).rejects.toThrow(/inventory_items_quantity_check/);
  });

  it('updates updated_at by itself', async () => {
    await customer(harness);
    await harness.sql("UPDATE users SET updated_at = now() - interval '1 day'");
    await harness.sql("UPDATE users SET name = 'Later'");
    const [row] = await harness.sql<{ recent: boolean }>("SELECT updated_at > now() - interval '1 minute' recent FROM users");
    expect(row!.recent).toBe(true);
  });

  it('has the report views', async () => {
    for (const view of ['rpt_orders_daily', 'rpt_best_sellers', 'rpt_payments_summary']) {
      expect((await app.query(`SELECT * FROM ${view}`)).rowCount).toBe(0);
    }
  });
});
