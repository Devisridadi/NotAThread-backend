/** Registration, sign-in, passwords, profile and the command-line admin account. */
import type { User } from '@nat/contracts/entities';
import {
  adminAccountSchema,
  type adminLoginSchema,
  type changePasswordSchema,
  type loginSchema,
  type profileSchema,
  type registerSchema,
  type resetPasswordSchema,
} from '@nat/contracts/identity/schemas';
import type { z } from 'zod';
import type { Audit, RequestContext } from '../../core/audit/audit';
import { randomToken, sha256 } from '../../core/crypto/crypto';
import { isUniqueViolation, type Database } from '../../core/db/database';
import { conflict, invalid, notFound, unauthenticated } from '../../core/errors/app-error';
import type { Principal } from '../../core/ports/identity.port';
import type { NotificationsPort } from '../../core/ports/notifications.port';
import { toUser } from './identity.mapper';
import { hashPassword, verifyPassword } from './identity.password';
import * as repository from './identity.repository';
import type { Sessions } from './identity.sessions';
import type { IdentitySettings, SignedIn } from './identity.types';

const MINUTE = 60_000;
const RESET_LINK_MINUTES = 30;
const CUSTOMER_LOCK_AFTER = 10;
const CUSTOMER_LOCK_MINUTES = 15;
/** An admin is paused after every fifth wrong try in a row: 15 min, then 30, 60 and so on. */
const ADMIN_LOCK_EVERY = 5;
const ADMIN_LOCK_MAX_MINUTES = 24 * 60;
/** "Forgot password" always takes at least this long, whether or not an account exists. */
const FORGOT_MIN_MS = 400;
const KEEP_ENDED_DAYS = 7;

export const CUSTOMER_REFUSED =
  'Mobile number or password is not right. After many wrong tries, sign-in pauses for a while; you can reset your password.';
export const ADMIN_REFUSED = 'Email or password is not right. After several wrong tries, sign-in pauses for a while.';
const REGISTER_REFUSED =
  'We could not create an account with these details. If you already have one, sign in or reset your password.';
const LINK_ENDED = 'This reset link is no longer valid. Ask for a new one.';

export interface IdentityServiceDeps {
  database: Database;
  audit: Audit;
  sessions: Sessions;
  notifications: NotificationsPort;
  settings: IdentitySettings;
}

export type IdentityService = ReturnType<typeof createIdentityService>;

export function createIdentityService({ database, audit, sessions, notifications, settings }: IdentityServiceDeps) {
  const locked = (user: repository.UserRow) => user.lockedUntil !== null && user.lockedUntil.getTime() > Date.now();

  /** Checks a password for sign-in. Every refusal looks the same and is recorded. */
  async function checkSignIn(
    user: repository.UserRow | null,
    role: repository.UserRow['role'],
    password: string,
    context: RequestContext,
    action: string,
  ): Promise<repository.UserRow | null> {
    const candidate = user && user.role === role && user.status === 'active' ? user : null;
    const matches = await verifyPassword(candidate?.passwordHash, password);
    if (candidate && matches && !locked(candidate)) return candidate;

    await database.withTx(async (tx) => {
      let lockedNow = false;
      // Tries during a pause are refused and recorded, but do not make the pause longer.
      if (candidate && !locked(candidate)) {
        const failures = await repository.addFailedLogin(tx.db, candidate.id);
        let minutes = 0;
        if (role === 'customer' && failures >= CUSTOMER_LOCK_AFTER) minutes = CUSTOMER_LOCK_MINUTES;
        if (role === 'admin' && failures % ADMIN_LOCK_EVERY === 0) {
          minutes = Math.min(ADMIN_LOCK_MAX_MINUTES, 15 * 2 ** (failures / ADMIN_LOCK_EVERY - 1));
        }
        if (minutes > 0) {
          lockedNow = true;
          await repository.updateUser(tx.db, candidate.id, {
            lockedUntil: new Date(Date.now() + minutes * MINUTE),
            // A customer starts counting afresh after the pause; an admin's pauses keep growing.
            ...(role === 'customer' ? { failedLoginCount: 0 } : {}),
          });
        }
      }
      const entry = { actorUserId: null, actorRole: 'system' as const, entityType: 'user', entityId: candidate?.id ?? null };
      await audit.record(tx, { ...entry, action: `${action}_failed` }, context);
      if (lockedNow) await audit.record(tx, { ...entry, action: 'auth.account_locked' }, context);
    });
    return null;
  }

  /** Starts a new session, ending the one the browser held before. */
  async function signIn(
    user: repository.UserRow,
    action: string,
    context: RequestContext,
    previous: Principal | null,
  ): Promise<SignedIn> {
    return database.withTx(async (tx) => {
      const fresh = await repository.updateUser(tx.db, user.id, { failedLoginCount: 0, lockedUntil: null });
      if (previous) await repository.revokeSession(tx.db, previous.sessionId);
      const session = await sessions.create(tx.db, fresh, context);
      await audit.record(
        tx,
        { actorUserId: user.id, actorRole: user.role, action, entityType: 'user', entityId: user.id },
        context,
      );
      return { user: toUser(fresh), session };
    });
  }

  async function requireUser(userId: string): Promise<repository.UserRow> {
    const user = await repository.findUserById(database.db, userId);
    if (!user) throw unauthenticated();
    return user;
  }

  return {
    signIn,
    checkSignIn,

    async register(
      input: z.output<typeof registerSchema>,
      context: RequestContext,
      previous: Principal | null,
    ): Promise<SignedIn> {
      const passwordHash = await hashPassword(input.password);
      try {
        return await database.withTx(async (tx) => {
          const user = await repository.insertUser(tx.db, {
            role: 'customer',
            name: input.name,
            email: input.email,
            mobileE164: input.mobile,
            passwordHash,
          });
          if (previous) await repository.revokeSession(tx.db, previous.sessionId);
          const session = await sessions.create(tx.db, user, context);
          await audit.record(
            tx,
            { actorUserId: user.id, actorRole: 'customer', action: 'auth.register', entityType: 'user', entityId: user.id },
            context,
          );
          return { user: toUser(user), session };
        });
      } catch (error) {
        // The same words whichever detail is taken, so neither is confirmed.
        if (isUniqueViolation(error)) throw conflict(REGISTER_REFUSED);
        throw error;
      }
    },

    async login(input: z.output<typeof loginSchema>, context: RequestContext, previous: Principal | null) {
      const found = await repository.findUserByMobile(database.db, input.mobile);
      const user = await checkSignIn(found, 'customer', input.password, context, 'auth.login');
      if (!user) throw unauthenticated(CUSTOMER_REFUSED);
      return signIn(user, 'auth.login', context, previous);
    },

    async adminLogin(input: z.output<typeof adminLoginSchema>, context: RequestContext, previous: Principal | null) {
      const found = await repository.findUserByEmail(database.db, input.email);
      const user = await checkSignIn(found, 'admin', input.password, context, 'auth.admin.login');
      if (!user) throw unauthenticated(ADMIN_REFUSED);
      return signIn(user, 'auth.admin.login', context, previous);
    },

    async logout(principal: Principal, context: RequestContext): Promise<void> {
      await database.withTx(async (tx) => {
        await repository.revokeSession(tx.db, principal.sessionId);
        await audit.record(
          tx,
          {
            actorUserId: principal.userId,
            actorRole: principal.role,
            action: principal.role === 'admin' ? 'auth.admin.logout' : 'auth.logout',
            entityType: 'user',
            entityId: principal.userId,
          },
          context,
        );
      });
    },

    /** Queues a reset link when a customer uses this email. Says nothing either way. */
    async forgotPassword(email: string, context: RequestContext): Promise<void> {
      const started = Date.now();
      const user = await repository.findUserByEmail(database.db, email);
      if (user && user.role === 'customer' && user.status === 'active') {
        const token = randomToken(32);
        const expiresAt = new Date(Date.now() + RESET_LINK_MINUTES * MINUTE);
        // After `#`, the token never reaches a web server's logs.
        const resetUrl = new URL('/reset-password', settings.appBaseUrl);
        resetUrl.hash = new URLSearchParams({ token }).toString();
        await database.withTx(async (tx) => {
          await repository.useUpResetTokens(tx.db, user.id);
          await repository.insertResetToken(tx.db, user.id, sha256(token), expiresAt);
          await notifications.queueEmail(tx, {
            template: 'password_reset',
            to: user.email,
            data: { name: user.name, resetUrl: resetUrl.toString(), expiresAt: expiresAt.toISOString() },
            relatedEntityType: 'user',
            relatedEntityId: user.id,
          });
          await audit.record(
            tx,
            {
              actorUserId: null,
              actorRole: 'system',
              action: 'auth.password_reset_requested',
              entityType: 'user',
              entityId: user.id,
            },
            context,
          );
        });
      }
      const left = FORGOT_MIN_MS - (Date.now() - started);
      if (left > 0) await new Promise((done) => setTimeout(done, left));
    },

    /** Sets a new password from a reset link: once only, and every device is signed out. */
    async resetPassword(input: z.output<typeof resetPasswordSchema>, context: RequestContext): Promise<void> {
      const passwordHash = await hashPassword(input.password);
      const done = await database.withTx(async (tx) => {
        const link = await repository.lockResetToken(tx.db, sha256(input.token));
        if (!link || link.usedAt || link.expiresAt.getTime() <= Date.now()) return false;
        const user = await repository.lockUser(tx.db, link.userId);
        if (!user || user.role !== 'customer' || user.status !== 'active') return false;
        await repository.useUpResetTokens(tx.db, user.id);
        await repository.updateUser(tx.db, user.id, { passwordHash, failedLoginCount: 0, lockedUntil: null });
        await repository.revokeUserSessions(tx.db, user.id);
        await audit.record(
          tx,
          { actorUserId: user.id, actorRole: 'customer', action: 'auth.password_reset', entityType: 'user', entityId: user.id },
          context,
        );
        return true;
      });
      if (!done) throw invalid(LINK_ENDED, [{ field: 'token', issue: LINK_ENDED }]);
    },

    /** Changes the password, signs out other devices and gives this one a new session. */
    async changePassword(
      principal: Principal,
      input: z.output<typeof changePasswordSchema>,
      context: RequestContext,
    ): Promise<SignedIn> {
      const current = await requireUser(principal.userId);
      if (!current.passwordHash) {
        throw conflict('This account signs in with Google. Use "Forgot password" to set a password.');
      }
      if (!(await verifyPassword(current.passwordHash, input.currentPassword))) {
        const issue = 'That is not your current password.';
        throw invalid(issue, [{ field: 'currentPassword', issue }]);
      }
      const passwordHash = await hashPassword(input.newPassword);
      return database.withTx(async (tx) => {
        const user = await repository.updateUser(tx.db, current.id, { passwordHash });
        await repository.useUpResetTokens(tx.db, user.id);
        await repository.revokeUserSessions(tx.db, user.id);
        const session = await sessions.create(tx.db, user, context);
        await audit.record(
          tx,
          { actorUserId: user.id, actorRole: user.role, action: 'auth.password_changed', entityType: 'user', entityId: user.id },
          context,
        );
        return { user: toUser(user), session };
      });
    },

    async getUser(userId: string): Promise<User> {
      return toUser(await requireUser(userId));
    },

    async updateProfile(userId: string, input: z.output<typeof profileSchema>, context: RequestContext): Promise<User> {
      try {
        return await database.withTx(async (tx) => {
          const before = await repository.lockUser(tx.db, userId);
          if (!before) throw unauthenticated();
          const changes = {
            ...(input.name !== undefined && input.name !== before.name ? { name: input.name } : {}),
            ...(input.email !== undefined && input.email !== before.email.toLowerCase() ? { email: input.email } : {}),
            ...(input.mobile !== undefined && input.mobile !== before.mobileE164 ? { mobileE164: input.mobile } : {}),
          };
          if (Object.keys(changes).length === 0) return toUser(before);
          const user = await repository.updateUser(tx.db, userId, changes);
          // A link sent to the old address must stop working.
          if ('email' in changes) await repository.useUpResetTokens(tx.db, userId);
          await audit.record(
            tx,
            {
              actorUserId: userId,
              actorRole: user.role,
              action: 'account.profile_updated',
              entityType: 'user',
              entityId: userId,
              // Which details changed, not their values.
              after: { changed: Object.keys(changes) },
            },
            context,
          );
          return toUser(user);
        });
      } catch (error) {
        for (const [constraint, field, issue] of [
          ['users_email_key', 'email', 'This email address cannot be used.'],
          ['users_mobile_key', 'mobile', 'This mobile number cannot be used.'],
        ] as const) {
          if (isUniqueViolation(error, constraint)) throw conflict(issue, [{ field, issue }]);
        }
        throw error;
      }
    },

    async createAdmin(input: z.input<typeof adminAccountSchema>): Promise<{ id: string }> {
      const account = adminAccountSchema.parse(input);
      const passwordHash = await hashPassword(account.password);
      try {
        return await database.withTx(async (tx) => {
          const user = await repository.insertUser(tx.db, {
            role: 'admin',
            name: account.name,
            email: account.email,
            passwordHash,
          });
          await audit.record(tx, {
            actorUserId: null,
            actorRole: 'system',
            action: 'admin.created',
            entityType: 'user',
            entityId: user.id,
          });
          return { id: user.id };
        });
      } catch (error) {
        if (isUniqueViolation(error, 'users_email_key')) {
          throw conflict('An account with this email already exists. Use another email, or --reset-password.');
        }
        throw error;
      }
    },

    async resetAdminPassword(email: string, password: string): Promise<void> {
      const account = adminAccountSchema.pick({ email: true, password: true }).parse({ email, password });
      const passwordHash = await hashPassword(account.password);
      await database.withTx(async (tx) => {
        const user = await repository.findUserByEmail(tx.db, account.email);
        if (!user || user.role !== 'admin') throw notFound('No admin account uses this email.');
        await repository.updateUser(tx.db, user.id, {
          passwordHash,
          status: 'active',
          failedLoginCount: 0,
          lockedUntil: null,
        });
        await repository.revokeUserSessions(tx.db, user.id);
        await audit.record(tx, {
          actorUserId: null,
          actorRole: 'system',
          action: 'admin.password_reset',
          entityType: 'user',
          entityId: user.id,
        });
      });
    },

    async purgeExpired(): Promise<void> {
      const before = new Date(Date.now() - KEEP_ENDED_DAYS * 24 * 60 * MINUTE);
      await repository.deleteEndedSessions(database.db, before);
      await repository.deleteEndedResetTokens(database.db, before);
    },
  };
}
