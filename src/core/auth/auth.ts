import { CSRF_COOKIES, CSRF_HEADER, SESSION_COOKIES, type SessionScope } from '@nat/contracts/auth';
import type { CookieOptions, Request, RequestHandler, Response } from 'express';
import type { RequestContext } from '../audit/audit';
import { hmac, randomToken, safeEqual } from '../crypto/crypto';
import { csrfInvalid, forbidden, unauthenticated } from '../errors/app-error';
import { readCookie } from '../http/cookies';
import type { IdentityPort, Principal } from '../ports/identity.port';
import { can, type Permission } from '../rbac/permissions';

const ANONYMOUS_TTL_MS = 12 * 60 * 60 * 1000;
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

interface AuthOptions {
  csrfSecret: string;
  ipSecret: string;
  /** Cookies are sent over HTTPS only. */
  secureCookies: boolean;
}

export type Auth = ReturnType<typeof createAuth>;

/**
 * Sessions, cookies, CSRF and role checks. `identity` supplies the sessions through its port, which
 * composition-root connects with `connect`.
 */
export function createAuth(options: AuthOptions) {
  let sessions: Pick<IdentityPort, 'resolveSession'> | null = null;

  const cookie = (expires: Date, httpOnly: boolean): CookieOptions => ({
    httpOnly,
    sameSite: 'lax',
    secure: options.secureCookies,
    path: '/',
    expires,
  });

  /** A token that only this server can make, tied to one session (or to nobody). */
  const signCsrf = (sessionId: string | null, nonce: string) =>
    hmac(options.csrfSecret, `${sessionId ?? 'anonymous'}.${nonce}`);

  const csrfFor = (sessionId: string | null) => {
    const nonce = randomToken(18);
    return `${nonce}.${signCsrf(sessionId, nonce)}`;
  };

  function validCsrf(token: string, sessionId: string | null): boolean {
    const [nonce, signature, extra] = token.split('.');
    return Boolean(nonce && signature && extra === undefined && safeEqual(signature, signCsrf(sessionId, nonce)));
  }

  /** Sends a new CSRF cookie and returns its value. */
  function issueCsrf(res: Response, scope: SessionScope, sessionId: string | null, expires?: Date): string {
    const token = csrfFor(sessionId);
    res.cookie(CSRF_COOKIES[scope], token, cookie(expires ?? new Date(Date.now() + ANONYMOUS_TTL_MS), false));
    return token;
  }

  function startSession(res: Response, scope: SessionScope, session: { token: string; id: string; expiresAt: Date }) {
    res.cookie(SESSION_COOKIES[scope], session.token, cookie(session.expiresAt, true));
    issueCsrf(res, scope, session.id, session.expiresAt);
  }

  function endSession(res: Response, scope: SessionScope) {
    const { expires: _unused, ...base } = cookie(new Date(0), true);
    res.clearCookie(SESSION_COOKIES[scope], base);
    res.clearCookie(CSRF_COOKIES[scope], { ...base, httpOnly: false });
  }

  /** Reads this scope's session cookie, if any. A dead cookie is cleared. Never refuses by itself. */
  function loadSession(scope: SessionScope): RequestHandler {
    return async (req, res, next) => {
      const token = readCookie(req, SESSION_COOKIES[scope]);
      if (!token) return next();
      if (!sessions) throw new Error('Sessions are not connected.');
      const found = await sessions.resolveSession(token);
      if (!found) {
        endSession(res, scope);
        return next();
      }
      res.locals.principal = found.principal;
      res.locals.sessionToken = token;
      if (found.renewed) {
        res.cookie(SESSION_COOKIES[scope], token, cookie(found.expiresAt, true));
        // The same value with a later end, so a page that is open keeps working.
        const csrf = readCookie(req, CSRF_COOKIES[scope]);
        if (csrf && validCsrf(csrf, found.principal.sessionId)) {
          res.cookie(CSRF_COOKIES[scope], csrf, cookie(found.expiresAt, false));
        } else {
          issueCsrf(res, scope, found.principal.sessionId, found.expiresAt);
        }
      }
      next();
    };
  }

  const principal = (res: Response): Principal | null => (res.locals.principal as Principal | undefined) ?? null;

  /** 401 without a session, 403 when the session's role may not do this. */
  function requirePermission(permission: Permission): RequestHandler {
    return (_req, res, next) => {
      const who = principal(res);
      if (!who) throw unauthenticated();
      if (!can(who.role, permission)) throw forbidden();
      next();
    };
  }

  /**
   * For POST, PUT, PATCH and DELETE: the header must repeat the cookie, and the value must belong to
   * the current session. Place after `loadSession`.
   */
  function requireCsrf(scope: SessionScope): RequestHandler {
    return (req, res, next) => {
      if (SAFE_METHODS.has(req.method)) return next();
      const header = req.get(CSRF_HEADER);
      const fromCookie = readCookie(req, CSRF_COOKIES[scope]);
      if (!header || !fromCookie || !safeEqual(header, fromCookie)) throw csrfInvalid();
      if (!validCsrf(header, principal(res)?.sessionId ?? null)) throw csrfInvalid();
      next();
    };
  }

  const context = (req: Request, res: Response): RequestContext => ({
    requestId: res.locals.requestId as string,
    ipHash: hmac(options.ipSecret, req.ip ?? 'unknown'),
    userAgent: (req.get('user-agent') ?? '').slice(0, 300),
  });

  return {
    connect(port: Pick<IdentityPort, 'resolveSession'>) {
      sessions = port;
    },
    loadSession,
    requirePermission,
    requireCsrf,
    issueCsrf,
    startSession,
    endSession,
    principal,
    /** The signed-in user, after `requirePermission` has run. */
    current(res: Response): Principal {
      const who = principal(res);
      if (!who) throw unauthenticated();
      return who;
    },
    context,
  };
}
