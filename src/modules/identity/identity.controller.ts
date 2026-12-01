/** Reads the request with the contracts schema, calls a service, shapes the answer. No rules here. */
import { API_PREFIX, type AuthProviders, type CsrfTokenResponse, type MessageResponse, type SessionScope } from '@nat/contracts/auth';
import {
  addressSchema,
  addressUpdateSchema,
  adminLoginSchema,
  changePasswordSchema,
  forgotPasswordSchema,
  linkGoogleSchema,
  loginSchema,
  profileSchema,
  registerSchema,
  resetPasswordSchema,
} from '@nat/contracts/identity/schemas';
import type { CookieOptions, Request, RequestHandler, Response } from 'express';
import type { Auth } from '../../core/auth/auth';
import { readCookie } from '../../core/http/cookies';
import { sendData, sendNothing } from '../../core/http/respond';
import { validate } from '../../core/validation/validate';
import type { AddressService } from './identity.addresses';
import { GOOGLE_STEP_SECONDS, type GoogleService } from './identity.google-service';
import type { IdentityService } from './identity.service';
import type { IdentitySettings, SignedIn } from './identity.types';

const FLOW_COOKIE = 'nat_oauth';
const LINK_COOKIE = 'nat_google_link';

interface Deps {
  auth: Auth;
  accounts: IdentityService;
  addresses: AddressService;
  google: GoogleService;
  settings: IdentitySettings;
}

export type IdentityController = ReturnType<typeof createIdentityController>;

export function createIdentityController({ auth, accounts, addresses, google, settings }: Deps) {
  const stepCookie: CookieOptions = {
    httpOnly: true,
    sameSite: 'lax',
    secure: settings.secureCookies,
    path: `${API_PREFIX}/auth/google`,
  };
  const setStep = (res: Response, name: string, value: string) =>
    res.cookie(name, value, { ...stepCookie, maxAge: GOOGLE_STEP_SECONDS * 1000 });

  /** Sends the session cookies and the user. */
  function welcome(res: Response, scope: SessionScope, { user, session }: SignedIn, status = 200) {
    auth.startSession(res, scope, session);
    sendData(res, user, status);
  }

  const userId = (res: Response) => auth.current(res).userId;
  const param = (req: Request) => String(req.params.id ?? '');

  return {
    csrf:
      (scope: SessionScope): RequestHandler =>
      (_req, res) => {
        const csrfToken = auth.issueCsrf(res, scope, auth.principal(res)?.sessionId ?? null);
        sendData<CsrfTokenResponse>(res, { csrfToken });
      },

    providers: ((_req, res) => sendData<AuthProviders>(res, { google: google.available })) satisfies RequestHandler,

    register: (async (req, res) => {
      const input = validate(registerSchema, req.body);
      welcome(res, 'customer', await accounts.register(input, auth.context(req, res), auth.principal(res)), 201);
    }) satisfies RequestHandler,

    login: (async (req, res) => {
      const input = validate(loginSchema, req.body);
      welcome(res, 'customer', await accounts.login(input, auth.context(req, res), auth.principal(res)));
    }) satisfies RequestHandler,

    adminLogin: (async (req, res) => {
      const input = validate(adminLoginSchema, req.body);
      welcome(res, 'admin', await accounts.adminLogin(input, auth.context(req, res), auth.principal(res)));
    }) satisfies RequestHandler,

    logout:
      (scope: SessionScope): RequestHandler =>
      async (req, res) => {
        const principal = auth.principal(res);
        if (principal) await accounts.logout(principal, auth.context(req, res));
        auth.endSession(res, scope);
        sendNothing(res);
      },

    me: (async (_req, res) => sendData(res, await accounts.getUser(userId(res)))) satisfies RequestHandler,

    forgotPassword: (async (req, res) => {
      const { email } = validate(forgotPasswordSchema, req.body);
      await accounts.forgotPassword(email, auth.context(req, res));
      sendData<MessageResponse>(res, { message: 'If an account uses that email, a reset link is on its way.' });
    }) satisfies RequestHandler,

    resetPassword: (async (req, res) => {
      const input = validate(resetPasswordSchema, req.body);
      await accounts.resetPassword(input, auth.context(req, res));
      // Every session ended, including any held by this browser.
      auth.endSession(res, 'customer');
      sendData<MessageResponse>(res, { message: 'Your password is changed. Sign in with the new one.' });
    }) satisfies RequestHandler,

    changePassword: (async (req, res) => {
      const input = validate(changePasswordSchema, req.body);
      welcome(res, 'customer', await accounts.changePassword(auth.current(res), input, auth.context(req, res)));
    }) satisfies RequestHandler,

    updateProfile: (async (req, res) => {
      const input = validate(profileSchema, req.body);
      sendData(res, await accounts.updateProfile(userId(res), input, auth.context(req, res)));
    }) satisfies RequestHandler,

    listAddresses: (async (_req, res) => sendData(res, await addresses.list(userId(res)))) satisfies RequestHandler,

    createAddress: (async (req, res) => {
      sendData(res, await addresses.create(userId(res), validate(addressSchema, req.body)), 201);
    }) satisfies RequestHandler,

    updateAddress: (async (req, res) => {
      sendData(res, await addresses.update(userId(res), param(req), validate(addressUpdateSchema, req.body)));
    }) satisfies RequestHandler,

    removeAddress: (async (req, res) => {
      await addresses.remove(userId(res), param(req));
      sendNothing(res);
    }) satisfies RequestHandler,

    googleStart: ((req, res) => {
      const { redirectTo, cookie } = google.start(req.query.next);
      if (cookie) setStep(res, FLOW_COOKIE, cookie);
      res.redirect(302, redirectTo);
    }) satisfies RequestHandler,

    googleCallback: (async (req, res) => {
      const outcome = await google.finish(
        req.query,
        readCookie(req, FLOW_COOKIE),
        auth.context(req, res),
        auth.principal(res),
      );
      // Each try is used once.
      res.clearCookie(FLOW_COOKIE, stepCookie);
      if (outcome.kind === 'signed-in') auth.startSession(res, 'customer', outcome.signedIn.session);
      if (outcome.kind === 'link') setStep(res, LINK_COOKIE, outcome.cookie);
      res.redirect(302, outcome.redirectTo);
    }) satisfies RequestHandler,

    googleLink: (async (req, res) => {
      const { password } = validate(linkGoogleSchema, req.body);
      const { next: _next, ...signedIn } = await google.link(
        readCookie(req, LINK_COOKIE),
        password,
        auth.context(req, res),
        auth.principal(res),
      );
      res.clearCookie(LINK_COOKIE, stepCookie);
      welcome(res, 'customer', signedIn);
    }) satisfies RequestHandler,
  };
}
