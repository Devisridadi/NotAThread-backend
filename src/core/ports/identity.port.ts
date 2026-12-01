import type { Role } from '@nat/contracts/enums';

/** Who is making a request. */
export interface Principal {
  userId: string;
  role: Role;
  /** The session's stored id (a hash of the cookie token). */
  sessionId: string;
}

export interface ResolvedSession {
  principal: Principal;
  expiresAt: Date;
  /** True when the expiry moved, so the cookies should be sent again. */
  renewed: boolean;
}

export interface NewAdmin {
  name: string;
  email: string;
  password: string;
}

export interface IdentityPort {
  /** The session behind a cookie token, or null when it is unknown, expired or revoked. */
  resolveSession(token: string): Promise<ResolvedSession | null>;
  /** Only for the command line: there is no public way to make an admin (D19). */
  createAdmin(input: NewAdmin): Promise<{ id: string }>;
  /** Only for the command line: sets a new password, unlocks the account and signs it out. */
  resetAdminPassword(email: string, password: string): Promise<void>;
  /** Removes sessions and reset links that ended some days ago. */
  purgeExpired(): Promise<void>;
}
