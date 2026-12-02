/** A customer's saved addresses. Someone else's address answers "not found". */
import type { Address } from '@nat/contracts/entities';
import { ADDRESS_LIMIT, addressProblems, type addressSchema, type addressUpdateSchema } from '@nat/contracts/identity/schemas';
import type { z } from 'zod';
import type { Database, Db } from '../../core/db/database';
import { conflict, invalid, notFound } from '../../core/errors/app-error';
import { toAddress } from './identity.mapper';
import * as repository from './identity.repository';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Optional text: nothing and an empty box are both stored as "none". */
const blank = (value: string | null | undefined) => value || null;

export type AddressService = ReturnType<typeof createAddressService>;

export function createAddressService(database: Database) {
  /** One change at a time for each customer, so there is always exactly one default. */
  const change = <T>(userId: string, work: (db: Db) => Promise<T>) =>
    database.withTx(async (tx) => {
      await repository.lockUser(tx.db, userId);
      return work(tx.db);
    });

  async function requireOwn(db: Db, id: string, userId: string) {
    const found = UUID.test(id) ? await repository.findAddress(db, id, userId) : null;
    if (!found) throw notFound('That address was not found.');
    return found;
  }

  return {
    async list(userId: string): Promise<Address[]> {
      return (await repository.listAddresses(database.db, userId)).map(toAddress);
    },

    async create(userId: string, input: z.output<typeof addressSchema>): Promise<Address> {
      return change(userId, async (db) => {
        const total = await repository.countAddresses(db, userId);
        if (total >= ADDRESS_LIMIT) {
          throw conflict(`You can save up to ${ADDRESS_LIMIT} addresses. Remove one to add another.`);
        }
        const isDefault = total === 0 || input.isDefault === true;
        if (isDefault) await repository.clearDefaultAddress(db, userId);
        const row = await repository.insertAddress(db, {
          userId,
          label: input.label,
          recipientName: input.recipientName,
          phoneE164: input.phone,
          line1: input.line1,
          line2: blank(input.line2),
          landmark: blank(input.landmark),
          city: input.city,
          state: input.state,
          pinCode: input.pinCode,
          countryCode: input.countryCode,
          isDefault,
        });
        return toAddress(row);
      });
    },

    async update(userId: string, id: string, input: z.output<typeof addressUpdateSchema>): Promise<Address> {
      return change(userId, async (db) => {
        const current = await requireOwn(db, id, userId);
        const { phone, line2, landmark, isDefault, ...rest } = input;
        // Only some fields may have been sent, so the rules are checked on the address as it will be.
        const problems = addressProblems({ countryCode: input.countryCode ?? current.countryCode, state: input.state ?? current.state, pinCode: input.pinCode ?? current.pinCode });
        if (problems[0]) throw invalid(problems[0].message, problems.map((item) => ({ field: item.field, issue: item.message })));
        const makeDefault = isDefault === true && !current.isDefault;
        if (makeDefault) await repository.clearDefaultAddress(db, userId);
        const row = await repository.updateAddress(db, id, userId, {
          ...rest,
          ...(phone !== undefined ? { phoneE164: phone } : {}),
          ...(line2 !== undefined ? { line2: blank(line2) } : {}),
          ...(landmark !== undefined ? { landmark: blank(landmark) } : {}),
          // The default moves only by choosing another one.
          isDefault: current.isDefault || makeDefault,
        });
        return toAddress(row!);
      });
    },

    async remove(userId: string, id: string): Promise<void> {
      await change(userId, async (db) => {
        const current = await requireOwn(db, id, userId);
        await repository.deleteAddress(db, id, userId);
        if (current.isDefault) {
          const [next] = await repository.listAddresses(db, userId);
          if (next) await repository.updateAddress(db, next.id, userId, { isDefault: true });
        }
      });
    },
  };
}
