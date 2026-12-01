/** The Google sign-in flow: start, return, and linking to an existing account (D11). */
import { safeInternalPath } from '@nat/contracts/safe-path';
import type { Audit, RequestContext } from '../../core/audit/audit';
import { createSealer, randomToken, safeEqual, sha256Base64Url } from '../../core/crypto/crypto';
import { isUniqueViolation, type Database } from '../../core/db/database';
import { conflict, unauthenticated } from '../../core/errors/app-error';
import { describeError, type Logger } from '../../core/logger/logger';
import type { Principal } from '../../core/ports/identity.port';
import { toUser } from './identity.mapper';
import * as repository from './identity.repository';
import type { IdentityService } from './identity.service';
import type { Sessions } from './identity.sessions';
import type { GoogleClient, IdentitySettings, SignedIn } from './identity.types';

/** How long the short-lived cookies of this flow last. */
export const GOOGLE_STEP_SECONDS = 10 * 60;
const START_AGAIN = 'Please start again with "Continue with Google".';
const PASSWORD_REFUSED =
  'That password is not right. After many wrong tries, sign-in pauses for a while; you can reset your password.';

interface PendingFlow {
  state: string;
  verifier: string;
  next: string | null;
}

interface PendingLink {
  userId: string;
  sub: string;
  next: string | null;
}

export type GoogleProblem = 'unavailable' | 'cancelled' | 'failed' | 'reset-password';

export type GoogleOutcome =
  | { kind: 'signed-in'; signedIn: SignedIn; redirectTo: string }
  | { kind: 'link'; cookie: string; redirectTo: string }
  | { kind: 'problem'; redirectTo: string };

interface Deps {
  database: Database;
  audit: Audit;
  logger: Logger;
  sessions: Sessions;
  accounts: IdentityService;
  settings: IdentitySettings;
  /** Null until the Google keys are set. */
  client: GoogleClient | null;
}

export type GoogleService = ReturnType<typeof createGoogleService>;

export function createGoogleService({ database, audit, logger, sessions, accounts, settings, client }: Deps) {
  const flows = createSealer(settings.sessionSecret, 'google-flow');
  const links = createSealer(settings.sessionSecret, 'google-link');

  const page = (path: string) => new URL(path, settings.appBaseUrl).toString();
  const loginPage = (query: Record<string, string>) => page(`/login?${new URLSearchParams(query).toString()}`);
  const problem = (reason: GoogleProblem): GoogleOutcome => ({ kind: 'problem', redirectTo: loginPage({ google: reason }) });

  /** A new Google user adds a mobile number first; everyone else goes where they were heading. */
  const destination = (hasMobile: boolean, next: string | null) =>
    hasMobile
      ? page(next ?? '/home')
      : loginPage({ step: 'add-mobile', ...(next ? { next } : {}) });

  return {
    available: client !== null,

    start(requestedNext: unknown): { redirectTo: string; cookie: string | null } {
      if (!client) return { redirectTo: loginPage({ google: 'unavailable' }), cookie: null };
      const flow: PendingFlow = {
        state: randomToken(24),
        verifier: randomToken(48),
        next: safeInternalPath(requestedNext),
      };
      return {
        redirectTo: client.authorizationUrl({ state: flow.state, codeChallenge: sha256Base64Url(flow.verifier) }),
        cookie: flows.seal(flow, GOOGLE_STEP_SECONDS),
      };
    },

    async finish(
      query: { code?: unknown; state?: unknown; error?: unknown },
      cookie: string | undefined,
      context: RequestContext,
      previous: Principal | null,
    ): Promise<GoogleOutcome> {
      if (!client) return problem('unavailable');
      const flow = flows.open<PendingFlow>(cookie);
      if (!flow || typeof query.state !== 'string' || !safeEqual(query.state, flow.state)) return problem('failed');
      if (query.error !== undefined) return problem('cancelled');
      if (typeof query.code !== 'string') return problem('failed');

      let profile;
      try {
        profile = await client.exchange(query.code, flow.verifier);
      } catch (error) {
        logger.warn({ requestId: context.requestId, error: describeError(error) }, 'google sign-in failed');
        return problem('failed');
      }
      if (!profile.emailVerified) return problem('failed');

      const usable = (user: repository.UserRow) => user.role === 'customer' && user.status === 'active';

      const linked = await repository.findUserByGoogleSub(database.db, profile.sub);
      if (linked) {
        if (!usable(linked)) return problem('failed');
        const signedIn = await accounts.signIn(linked, 'auth.google_login', context, previous);
        return { kind: 'signed-in', signedIn, redirectTo: destination(linked.mobileE164 !== null, flow.next) };
      }

      const sameEmail = await repository.findUserByEmail(database.db, profile.email);
      if (sameEmail) {
        if (!usable(sameEmail)) return problem('failed');
        // Linking needs the account's password. Without one, a reset link proves who they are.
        if (!sameEmail.passwordHash) return problem('reset-password');
        const pending: PendingLink = { userId: sameEmail.id, sub: profile.sub, next: flow.next };
        return {
          kind: 'link',
          cookie: links.seal(pending, GOOGLE_STEP_SECONDS),
          redirectTo: loginPage({ step: 'link-google', ...(flow.next ? { next: flow.next } : {}) }),
        };
      }

      const name = (profile.name?.trim() || profile.email.split('@')[0] || 'Customer').slice(0, 100);
      try {
        const signedIn = await database.withTx(async (tx) => {
          const user = await repository.insertUser(tx.db, {
            role: 'customer',
            name,
            email: profile.email,
            googleSub: profile.sub,
          });
          if (previous) await repository.revokeSession(tx.db, previous.sessionId);
          const session = await sessions.create(tx.db, user, context);
          await audit.record(
            tx,
            { actorUserId: user.id, actorRole: 'customer', action: 'auth.google_register', entityType: 'user', entityId: user.id },
            context,
          );
          return { user: toUser(user), session };
        });
        return { kind: 'signed-in', signedIn, redirectTo: destination(false, flow.next) };
      } catch (error) {
        if (isUniqueViolation(error)) return problem('failed');
        throw error;
      }
    },

    /** The password of the existing account confirms that the Google sign-in may be added to it. */
    async link(
      cookie: string | undefined,
      password: string,
      context: RequestContext,
      previous: Principal | null,
    ): Promise<SignedIn & { next: string | null }> {
      const pending = links.open<PendingLink>(cookie);
      if (!pending) throw unauthenticated(START_AGAIN);
      const found = await repository.findUserById(database.db, pending.userId);
      const user = await accounts.checkSignIn(found, 'customer', password, context, 'auth.google_link');
      if (!user) throw unauthenticated(PASSWORD_REFUSED);
      if (user.googleSub && user.googleSub !== pending.sub) {
        throw conflict('This account is already linked to a different Google account.');
      }
      try {
        await database.withTx(async (tx) => {
          await repository.updateUser(tx.db, user.id, { googleSub: pending.sub });
          await audit.record(
            tx,
            { actorUserId: user.id, actorRole: 'customer', action: 'auth.google_linked', entityType: 'user', entityId: user.id },
            context,
          );
        });
      } catch (error) {
        if (isUniqueViolation(error, 'users_google_sub_key')) throw conflict(START_AGAIN);
        throw error;
      }
      const signedIn = await accounts.signIn({ ...user, googleSub: pending.sub }, 'auth.google_login', context, previous);
      return { ...signedIn, next: pending.next };
    },
  };
}
