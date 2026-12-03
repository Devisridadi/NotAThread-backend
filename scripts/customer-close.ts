// Closes a customer account when the customer asks (docs/privacy-requests.md). Without --confirm it only
// shows what would happen.
//   npm run customer:close -- --email name@example.com --reason "Asked by email on 3 Dec" [--confirm]
//   npm run customer:close -- --mobile 9876543210 --reason "Asked on WhatsApp" [--confirm]   (no email on record)
import { parseArgs } from 'node:util';
import { closeAccount } from '../src/core/accounts/close-account';
import { loadEnv } from '../src/core/config/env';
import { runScript } from './run-script';

await runScript(async () => {
  const { values } = parseArgs({ options: { email: { type: 'string' }, mobile: { type: 'string' }, reason: { type: 'string' }, confirm: { type: 'boolean', default: false } } });
  if (Boolean(values.email) === Boolean(values.mobile) || !values.reason?.trim()) throw new Error('Give --email or --mobile (one of them), and --reason.');
  const env = loadEnv();
  if (!env.DATABASE_MIGRATION_URL) throw new Error('Set DATABASE_MIGRATION_URL (the owner role).');
  const result = await closeAccount(env.DATABASE_MIGRATION_URL, { ...(values.email ? { email: values.email } : { mobile: values.mobile! }), reason: values.reason.trim(), confirm: values.confirm });
  const { addresses, wishlist, notifications, cartLines } = result.removed;
  console.log(`${result.done ? 'Account closed. Removed' : 'Would remove'}: ${addresses} addresses, ${wishlist} wishlist pieces, ${notifications} notifications, ${cartLines} cart lines, and the name, email, mobile and sign-in.`);
  console.log(`Orders kept as business records: ${result.ordersKept}. Older backups still hold the details until they are replaced.`);
  if (!result.done) console.log('Nothing was changed. Add --confirm to do it.');
});
