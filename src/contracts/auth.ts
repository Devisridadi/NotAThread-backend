/** Sign-in names and shapes shared by the API, web and admin (ARCHITECTURE.md 4.2). */

export type SessionScope = 'customer' | 'admin';

export const SESSION_COOKIES = { customer: 'nat_session', admin: 'nat_admin_session' } as const;
/** Readable by the page, which repeats the value in the CSRF header. */
export const CSRF_COOKIES = { customer: 'nat_csrf', admin: 'nat_admin_csrf' } as const;
export const CSRF_HEADER = 'X-CSRF-Token';

/** Paths below `/api/v1`. */
export const apiPaths = {
  auth: {
    csrf: '/auth/csrf',
    providers: '/auth/providers',
    register: '/auth/register',
    login: '/auth/login',
    logout: '/auth/logout',
    me: '/auth/me',
    forgotPassword: '/auth/password/forgot',
    resetPassword: '/auth/password/reset',
    googleStart: '/auth/google/start',
    googleCallback: '/auth/google/callback',
    googleLink: '/auth/google/link',
  },
  adminAuth: {
    csrf: '/auth/admin/csrf',
    login: '/auth/admin/login',
    logout: '/auth/admin/logout',
    me: '/auth/admin/me',
  },
  me: {
    profile: '/me',
    password: '/me/password',
    addresses: '/me/addresses',
    address: (id: string) => `/me/addresses/${encodeURIComponent(id)}`,
  },
} as const;

export const API_PREFIX = '/api/v1';

export interface CsrfTokenResponse {
  csrfToken: string;
}

/** Which optional ways of signing in are switched on. */
export interface AuthProviders {
  google: boolean;
}

/** A plain confirmation, for requests that return nothing else. */
export interface MessageResponse {
  message: string;
}
