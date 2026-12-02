// Closes a customer account when the customer asks (docs/privacy-requests.md). Without --confirm it only
// shows what would happen.
//   npm run customer:close -- --email name@example.com --reason "Asked by email on 3 Dec" [--confirm]
import { parseArgs } from 'node:util';
import { closeAccount } from '../src/core/accounts/close-account';
import { loadEnv } from '../src/core/config/env';
import { runScript } from './run-script';

await runScript(async () => {
  const { values } = parseArgs({ options: { email: { type: 'string' }, reason: { type: 'string' }, confirm: { type: 'boolean', default: false } } });
  if (!values.email || !values.reason?.trim()) throw new Error('Give --email and --reason.');
  const env = loadEnv();
  if (!env.DATABASE_MIGRATION_URL) throw new Error('Set DATABASE_MIGRATION_URL (the owner role).');
  const result = await closeAccount(env.DATABASE_MIGRATION_URL, { email: values.email, reason: values.reason.trim(), confirm: values.confirm });
  const { addresses, wishlist, notifications, cartLines } = result.removed;
  console.log(`${result.done ? 'Account closed. Removed' : 'Would remove'}: ${addresses} addresses, ${wishlist} wishlist pieces, ${notifications} notifications, ${cartLines} cart lines, and the name, email, mobile and sign-in.`);
  console.log(`Orders kept as business records: ${result.ordersKept}. Older backups still hold the details until they are replaced.`);
  if (!result.done) console.log('Nothing was changed. Add --confirm to do it.');
});
