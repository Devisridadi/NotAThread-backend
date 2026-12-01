import type { IdentityPort } from '../../core/ports/identity.port';
import type { IdentityService } from './identity.service';
import type { Sessions } from './identity.sessions';

export const createIdentityPort = (accounts: IdentityService, sessions: Sessions): IdentityPort => ({
  resolveSession: (token) => sessions.resolve(token),
  createAdmin: (input) => accounts.createAdmin(input),
  resetAdminPassword: (email, password) => accounts.resetAdminPassword(email, password),
  purgeExpired: () => accounts.purgeExpired(),
});
