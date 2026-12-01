/** Server-side sessions: the cookie holds a random token, the database only its hash (D4). */
import type { RequestContext } from '../../core/audit/audit';
import { randomToken, sha256 } from '../../core/crypto/crypto';
import type { Database, Db } from '../../core/db/database';
import type { ResolvedSession } from '../../core/ports/identity.port';
import * as repository from './identity.repository';
import type { IdentitySettings, IssuedSession } from './identity.types';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
/** A customer who keeps visiting must still sign in again after this long. */
const CUSTOMER_ABSOLUTE_DAYS = 180;
/** The expiry is moved at most this often, to spare writes. */
const RENEW_AFTER = { customer: 60 * MINUTE, admin: MINUTE } as const;

export type Sessions = ReturnType<typeof createSessions>;

export function createSessions(database: Database, settings: IdentitySettings) {
  const lifetime = (role: repository.UserRow['role']) =>
    role === 'admin'
      ? { idle: settings.adminIdleMinutes * MINUTE, absolute: settings.adminAbsoluteHours * 60 * MINUTE }
      : {
          idle: settings.customerSessionDays * DAY,
          absolute: Math.max(CUSTOMER_ABSOLUTE_DAYS, settings.customerSessionDays) * DAY,
        };

  return {
    async create(db: Db, user: repository.UserRow, context: RequestContext): Promise<IssuedSession> {
      const token = randomToken(32);
      const id = sha256(token);
      const now = Date.now();
      const { idle, absolute } = lifetime(user.role);
      const expiresAt = new Date(now + Math.min(idle, absolute));
      await repository.insertSession(db, {
        id,
        userId: user.id,
        role: user.role,
        lastSeenAt: new Date(now),
        expiresAt,
        absoluteExpiresAt: new Date(now + absolute),
        ipHash: context.ipHash,
        userAgent: context.userAgent,
      });
      return { token, id, expiresAt };
    },

    async resolve(token: string): Promise<ResolvedSession | null> {
      if (token.length > 200) return null;
      const id = sha256(token);
      const found = await repository.findSessionWithUser(database.db, id);
      if (!found) return null;
      const { session, user } = found;
      const now = Date.now();
      const { idle } = lifetime(session.role);
      const over =
        session.revokedAt !== null ||
        session.expiresAt.getTime() <= now ||
        session.absoluteExpiresAt.getTime() <= now ||
        // The settings may have been tightened since the session began.
        session.lastSeenAt.getTime() + idle <= now ||
        user.status !== 'active' ||
        user.role !== session.role;
      if (over) return null;

      const principal = { userId: user.id, role: user.role, sessionId: id };
      if (now - session.lastSeenAt.getTime() < RENEW_AFTER[session.role]) {
        return { principal, expiresAt: session.expiresAt, renewed: false };
      }
      const expiresAt = new Date(Math.min(now + idle, session.absoluteExpiresAt.getTime()));
      await repository.touchSession(database.db, id, new Date(now), expiresAt);
      return { principal, expiresAt, renewed: true };
    },
  };
}
