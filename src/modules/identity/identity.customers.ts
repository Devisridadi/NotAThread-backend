/** What the admin may do with customer accounts: look, disable or enable, and send a reset link. */
import type { AdminCustomer, customerQuerySchema, customerStatusSchema } from '@nat/contracts/identity/admin';
import type { z } from 'zod';
import type { Audit, RequestContext } from '../../core/audit/audit';
import type { Database } from '../../core/db/database';
import { conflict, notFound } from '../../core/errors/app-error';
import { toAddress, toUser } from './identity.mapper';
import * as repository from './identity.repository';
import type { IdentityService } from './identity.service';

export interface Actor {
  userId: string;
  context: RequestContext;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function createCustomerAdmin({ database, audit, accounts }: { database: Database; audit: Audit; accounts: IdentityService }) {
  async function views(rows: repository.UserRow[]): Promise<AdminCustomer[]> {
    const ids = rows.map((row) => row.id);
    const [addresses, seen] = await Promise.all([repository.addressesOf(database.db, ids), repository.lastSeen(database.db, ids)]);
    return rows.map((row) => ({
      ...toUser(row),
      addresses: addresses.filter((item) => item.userId === row.id).map(toAddress),
      lastSeenAt: seen.get(row.id)?.toISOString() ?? null,
    }));
  }

  async function customer(id: string) {
    const row = UUID.test(id) ? await repository.findUserById(database.db, id) : null;
    if (!row || row.role !== 'customer') throw notFound('That customer was not found.');
    return row;
  }

  const one = async (id: string) => (await views([await customer(id)]))[0]!;

  return {
    async list(query: z.output<typeof customerQuerySchema>) {
      const { rows, total } = await repository.pageCustomers(database.db, query.q, query.page, query.pageSize);
      return { items: await views(rows), total };
    },

    get: one,

    /** Disabling signs the customer out everywhere. Their orders stay as they are. */
    async setStatus(id: string, input: z.output<typeof customerStatusSchema>, actor: Actor): Promise<AdminCustomer> {
      await customer(id);
      await database.withTx(async (tx) => {
        const held = (await repository.lockUser(tx.db, id))!;
        if (held.status === input.status) throw conflict(`This account is already ${input.status}.`);
        await repository.updateUser(tx.db, id, { status: input.status, failedLoginCount: 0, lockedUntil: null });
        if (input.status === 'disabled') {
          await repository.revokeUserSessions(tx.db, id);
          await repository.useUpResetTokens(tx.db, id);
        }
        await audit.record(tx, { actorUserId: actor.userId, actorRole: 'admin', action: `customer.${input.status === 'disabled' ? 'disabled' : 'enabled'}`, entityType: 'user', entityId: id, before: { status: held.status }, after: { status: input.status }, reason: input.reason }, actor.context);
      });
      return one(id);
    },

    async sendReset(id: string, reason: string, actor: Actor): Promise<AdminCustomer> {
      const row = await customer(id);
      if (row.status !== 'active') throw conflict('Enable the account first: a disabled account cannot reset its password.');
      if (!row.email) throw conflict('This customer has no email address, so no link can be sent.');
      await accounts.forgotPassword(row.email, actor.context);
      await database.withTx((tx) =>
        audit.record(tx, { actorUserId: actor.userId, actorRole: 'admin', action: 'customer.reset_sent', entityType: 'user', entityId: id, reason }, actor.context),
      );
      return one(id);
    },
  };
}
