/** The customer behind an order the admin adds for a sale made outside the website. */
import type { Audit } from '../../core/audit/audit';
import { isUniqueViolation } from '../../core/db/database';
import { conflict, notFound } from '../../core/errors/app-error';
import type { Buyer, IdentityPort } from '../../core/ports/identity.port';
import * as repository from './identity.repository';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const toBuyer = (row: repository.UserRow): Buyer => ({
  id: row.id,
  name: row.name,
  email: row.email,
  mobileE164: row.mobileE164,
  canSignIn: row.passwordHash !== null || row.googleSub !== null,
});

export const createBuyers = (audit: Audit): IdentityPort['buyer'] => async (tx, input, address, actor) => {
  const taken = async (email: string) => {
    const other = await repository.findUserByEmail(tx.db, email);
    if (other) throw conflict(other.role === 'customer' ? `${other.name} already uses this email. Choose them from your customers.` : 'This email cannot be used for a customer.');
  };
  const record = (userId: string, action: string) =>
    audit.record(tx, { actorUserId: actor.userId, actorRole: 'admin', action, entityType: 'user', entityId: userId }, actor.context);

  try {
    if ('id' in input) {
      const found = UUID.test(input.id) ? await repository.lockUser(tx.db, input.id) : null;
      if (!found || found.role !== 'customer') throw notFound('That customer was not found.');
      if (!input.email || input.email === found.email?.toLowerCase()) return toBuyer(found);
      if (found.email) throw conflict('This customer already has an email address.');
      await taken(input.email);
      const updated = await repository.updateUser(tx.db, found.id, { email: input.email });
      await record(found.id, 'customer.email_added');
      return toBuyer(updated);
    }
    const holder = await repository.findUserByMobile(tx.db, input.mobile);
    if (holder) throw conflict(holder.role === 'customer' ? `${holder.name} already uses this mobile number. Choose them from your customers.` : 'This mobile number cannot be used for a customer.');
    if (input.email) await taken(input.email);
    const user = await repository.insertUser(tx.db, { role: 'customer', name: input.name, email: input.email ?? null, mobileE164: input.mobile });
    await repository.insertAddress(tx.db, { userId: user.id, label: 'Delivery', ...address, isDefault: true });
    await record(user.id, 'customer.added');
    return toBuyer(user);
  } catch (error) {
    if (isUniqueViolation(error)) throw conflict('Someone else just used this mobile number or email. Please try again.');
    throw error;
  }
};
