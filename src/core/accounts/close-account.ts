/**
 * A customer's request to close their account (privacy policy). Personal details are removed; orders,
 * payments and receipts stay as business records. Needs the owner role: the app role may not do this.
 */
import pg from 'pg';

export interface CloseResult {
  userId: string;
  done: boolean;
  removed: { addresses: number; wishlist: number; notifications: number; cartLines: number };
  ordersKept: number;
}

const OPEN_WORK: [label: string, query: string][] = [
  ['orders that are not delivered or cancelled', "SELECT count(*) FROM orders WHERE user_id = $1 AND status NOT IN ('delivered', 'cancelled')"],
  ['open custom or bulk requests', "SELECT count(*) FROM custom_requests WHERE user_id = $1 AND status IN ('submitted', 'under_review', 'quoted')"],
  ['refunds not yet settled', "SELECT count(*) FROM refunds r JOIN orders o ON o.id = r.order_id WHERE o.user_id = $1 AND r.status IN ('pending', 'approved')"],
  ['approved reviews (hide them in Admin, Reviews first)', "SELECT count(*) FROM reviews WHERE user_id = $1 AND status = 'approved'"],
];

export async function closeAccount(ownerUrl: string, input: { email: string; reason: string; confirm: boolean }): Promise<CloseResult> {
  const client = new pg.Client({ connectionString: ownerUrl });
  await client.connect();
  try {
    await client.query('BEGIN');
    const found = await client.query<{ id: string }>("SELECT id FROM users WHERE email = $1 AND role = 'customer' FOR UPDATE", [input.email]);
    const userId = found.rows[0]?.id;
    if (!userId) throw new Error('No customer account has that email address.');
    const count = async (query: string) => Number((await client.query<{ count: string }>(query, [userId])).rows[0]!.count);
    const open: string[] = [];
    for (const [label, query] of OPEN_WORK) if ((await count(query)) > 0) open.push(label);
    if (open.length > 0) throw new Error(`This account cannot be closed yet. It has ${open.join('; ')}.`);

    const remove = async (query: string) => (await client.query(query, [userId])).rowCount ?? 0;
    const removed = {
      cartLines: await remove('DELETE FROM cart_items WHERE cart_id IN (SELECT id FROM carts WHERE user_id = $1)'),
      wishlist: await remove('DELETE FROM wishlist_items WHERE user_id = $1'),
      addresses: await remove('DELETE FROM addresses WHERE user_id = $1'),
      notifications: await remove('DELETE FROM notifications WHERE user_id = $1'),
    };
    for (const table of ['carts', 'sessions', 'password_reset_tokens', 'idempotency_keys']) {
      await remove(`DELETE FROM ${table} WHERE user_id = $1`);
    }
    // The address cannot receive mail, and no password can match this stored value.
    await client.query(
      `UPDATE users SET name = 'Closed account', email = 'closed-' || id || '@closed.invalid', mobile_e164 = NULL,
         google_sub = NULL, password_hash = '!closed', totp_secret_enc = NULL, status = 'disabled', updated_at = now()
       WHERE id = $1`,
      [userId],
    );
    await client.query(
      "INSERT INTO audit_logs (actor_role, action, entity_type, entity_id, reason) VALUES ('system', 'customer.closed', 'user', $1, $2)",
      [userId, input.reason],
    );
    const ordersKept = await count('SELECT count(*) FROM orders WHERE user_id = $1');
    await client.query(input.confirm ? 'COMMIT' : 'ROLLBACK');
    return { userId, done: input.confirm, removed, ordersKept };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    await client.end();
  }
}
