/**
 * A customer's request to close their account (privacy policy). Personal details are removed; orders,
 * payments and receipts stay as business records. Needs the owner role: the app role may not do this.
 */
import { mobileSchema } from '@nat/contracts/identity/schemas';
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

/** Named by email, or by mobile for a customer the shop added without one (WhatsApp and other direct orders). */
export type CloseInput = { reason: string; confirm: boolean } & ({ email: string } | { mobile: string });

function named(input: CloseInput): { query: string; value: string; label: string } {
  const select = "SELECT id FROM users WHERE role = 'customer' AND";
  if ('email' in input) return { query: `${select} email = $1 FOR UPDATE`, value: input.email, label: 'email address' };
  const mobile = mobileSchema.safeParse(input.mobile);
  if (!mobile.success) throw new Error(mobile.error.issues[0]!.message);
  return { query: `${select} mobile_e164 = $1 FOR UPDATE`, value: mobile.data, label: 'mobile number' };
}

export async function closeAccount(ownerUrl: string, input: CloseInput): Promise<CloseResult> {
  const who = named(input);
  const client = new pg.Client({ connectionString: ownerUrl });
  await client.connect();
  try {
    await client.query('BEGIN');
    const found = await client.query<{ id: string }>(who.query, [who.value]);
    const userId = found.rows[0]?.id;
    if (!userId) throw new Error(`No customer account has that ${who.label}.`);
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
