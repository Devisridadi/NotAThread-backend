import * as repository from './identity.repository';
import { toAddress } from './identity.mapper';
import type { Audit } from '../../core/audit/audit';
import type { Database } from '../../core/db/database';
import { createBuyers } from './identity.buyers';
import type { IdentityPort } from '../../core/ports/identity.port';
import type { IdentityService } from './identity.service';
import type { Sessions } from './identity.sessions';

export const createIdentityPort = (accounts: IdentityService, sessions: Sessions, database: Database, audit: Audit): IdentityPort => ({
  buyer: createBuyers(audit),
  async people(ids) {
    const rows = await repository.findUsersByIds(database.db, [...new Set(ids)]);
    return new Map(rows.map((row) => [row.id, { id: row.id, name: row.name, email: row.email, mobileE164: row.mobileE164 }]));
  },
  async searchPeople(text) {
    return (await repository.searchUsers(database.db, text, 50)).map((row) => row.id);
  },
  async address(userId, addressId) {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(addressId)) return null;
    const row = await repository.findAddress(database.db, addressId, userId);
    return row ? toAddress(row) : null;
  },
  resolveSession: (token) => sessions.resolve(token),
  createAdmin: (input) => accounts.createAdmin(input),
  resetAdminPassword: (email, password) => accounts.resetAdminPassword(email, password),
  purgeExpired: () => accounts.purgeExpired(),
});
