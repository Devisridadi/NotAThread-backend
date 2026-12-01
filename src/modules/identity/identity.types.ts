import type { User } from '@nat/contracts/entities';

export interface IdentitySettings {
  appBaseUrl: string;
  customerSessionDays: number;
  adminIdleMinutes: number;
  adminAbsoluteHours: number;
  sessionSecret: string;
  secureCookies: boolean;
}

/** A new session. `token` goes into the cookie and is never stored. */
export interface IssuedSession {
  token: string;
  id: string;
  expiresAt: Date;
}

export interface SignedIn {
  user: User;
  session: IssuedSession;
}

/** What Google tells us about the person, after the code exchange. */
export interface GoogleProfile {
  sub: string;
  email: string;
  emailVerified: boolean;
  name: string | null;
}

export interface GoogleClient {
  authorizationUrl(request: { state: string; codeChallenge: string }): string;
  /** Swaps the code for the person's profile. Throws when Google refuses or the answer is wrong. */
  exchange(code: string, codeVerifier: string): Promise<GoogleProfile>;
}
