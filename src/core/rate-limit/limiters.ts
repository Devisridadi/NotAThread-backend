import { API_PREFIX, apiPaths } from '@nat/contracts/auth';
import type { Request, RequestHandler, Response } from 'express';
import { ipKeyGenerator, rateLimit } from 'express-rate-limit';
import { sha256 } from '../crypto/crypto';
import { rateLimited } from '../errors/app-error';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

const address = (req: Request) => ipKeyGenerator(req.ip ?? 'unknown');

/** The shop's public reads: the web server asks for them on behalf of many visitors, so they have their own, wider limit. */
const PUBLIC_READS = /^\/api\/v1\/(collections|products|offers|service-areas\/check|assets|content|site-settings|reviews\/featured|reviews\/[0-9a-f-]{36}\/photos)(\/|$)/;

/** "Who am I?" is asked by the web and admin servers for every private page and prefetched link. */
const SESSION_CHECKS = new Set([`${API_PREFIX}${apiPaths.auth.me}`, `${API_PREFIX}${apiPaths.adminAuth.me}`]);

/** A value from the request body as a stable key, without keeping the value itself. */
function bodyKey(req: Request, field: string): string {
  const value = (req.body as Record<string, unknown> | undefined)?.[field];
  if (typeof value !== 'string') return 'none';
  const simple = value.trim().toLowerCase();
  // `98765 43210`, `+919876543210` and `9876543210` are the same mobile number.
  const normal = field === 'mobile' ? simple.replace(/[\s().-]/g, '').replace(/^\+91/, '') : simple;
  return sha256(normal.slice(0, 300));
}

interface Limit {
  windowMs: number;
  limit: number;
  key: (req: Request, res: Response) => string;
  /** Count only refused tries, so a person who signs in correctly is never held up. */
  failuresOnly?: boolean;
  /** Requests this limit leaves to another one. */
  except?: (req: Request) => boolean;
}

function limiter({ windowMs, limit, key, failuresOnly = false, except }: Limit): RequestHandler {
  return rateLimit({
    windowMs,
    limit,
    keyGenerator: key,
    skipSuccessfulRequests: failuresOnly,
    skip: (req) => except?.(req) ?? false,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    handler(req, _res, next) {
      const reset = (req as Request & { rateLimit?: { resetTime?: Date } }).rateLimit?.resetTime?.getTime();
      next(rateLimited(Math.max(1, Math.ceil(((reset ?? Date.now() + windowMs) - Date.now()) / 1000))));
    },
  });
}

const userKey = (_req: Request, res: Response) => (res.locals.principal as { userId: string }).userId;

/**
 * The named limits (ARCHITECTURE.md 4.5). Counts are kept in memory, which suits the single API
 * instance (D21); each call makes new, empty counters.
 */
export function createLimiters() {
  return {
    general: limiter({ windowMs: MINUTE, limit: 300, key: address, except: (req) => SESSION_CHECKS.has(req.path) || PUBLIC_READS.test(req.path) }),
    publicReads: limiter({ windowMs: MINUTE, limit: 3000, key: address }),
    /** Its own, wider limit: one page view can ask about twenty times. */
    sessionCheck: limiter({ windowMs: MINUTE, limit: 6000, key: address }),
    customerLogin: [
      // Many mobile numbers from one place.
      limiter({ windowMs: 15 * MINUTE, limit: 30, key: address, failuresOnly: true }),
      limiter({ windowMs: 15 * MINUTE, limit: 5, key: (req) => `${address(req)}:${bodyKey(req, 'mobile')}`, failuresOnly: true }),
    ],
    adminLogin: [
      limiter({ windowMs: 15 * MINUTE, limit: 15, key: address, failuresOnly: true }),
      limiter({ windowMs: 15 * MINUTE, limit: 5, key: (req) => `${address(req)}:${bodyKey(req, 'email')}`, failuresOnly: true }),
    ],
    register: limiter({ windowMs: HOUR, limit: 10, key: address }),
    forgotPassword: [
      limiter({ windowMs: HOUR, limit: 5, key: address }),
      limiter({ windowMs: HOUR, limit: 3, key: (req) => bodyKey(req, 'email') }),
    ],
    resetPassword: limiter({ windowMs: HOUR, limit: 10, key: address, failuresOnly: true }),
    linkGoogle: limiter({ windowMs: 15 * MINUTE, limit: 5, key: address, failuresOnly: true }),
    changePassword: limiter({ windowMs: 15 * MINUTE, limit: 5, key: userKey, failuresOnly: true }),
    cartChanges: limiter({ windowMs: 15 * MINUTE, limit: 300, key: userKey }),
    checkout: limiter({ windowMs: 15 * MINUTE, limit: 120, key: userKey }),
    placeOrder: limiter({ windowMs: HOUR, limit: 30, key: userKey }),
    contact: limiter({ windowMs: HOUR, limit: 5, key: address }),
    submitRequest: limiter({ windowMs: HOUR, limit: 10, key: userKey }),
    messages: limiter({ windowMs: HOUR, limit: 60, key: userKey }),
    uploads: limiter({ windowMs: HOUR, limit: 120, key: userKey }),
    profileChange: limiter({ windowMs: HOUR, limit: 20, key: userKey }),
  };
}

export type Limiters = ReturnType<typeof createLimiters>;
