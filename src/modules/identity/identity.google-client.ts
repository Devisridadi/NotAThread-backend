/**
 * Google sign-in with the authorization code flow and PKCE (ARCHITECTURE.md 3.3). Only the Google
 * account id is kept; no Google token is stored.
 */
import type { GoogleClient, GoogleProfile } from './identity.types';

const AUTHORIZE = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN = 'https://oauth2.googleapis.com/token';
const ISSUERS = ['https://accounts.google.com', 'accounts.google.com'];

interface GoogleOptions {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  /** Replaced in tests. */
  fetch?: typeof fetch;
}

interface IdClaims {
  iss?: string;
  aud?: string;
  exp?: number;
  sub?: string;
  email?: string;
  email_verified?: boolean | string;
  name?: string;
}

export function createGoogleClient(options: GoogleOptions): GoogleClient {
  const send = options.fetch ?? fetch;

  /**
   * The ID token comes straight from Google over HTTPS in answer to our secret, so its claims are
   * checked here without checking its signature again (OpenID Connect Core 3.1.3.7).
   */
  function readClaims(idToken: unknown): GoogleProfile {
    const body = typeof idToken === 'string' ? idToken.split('.')[1] : undefined;
    if (!body) throw new Error('Google sent no identity.');
    const claims = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as IdClaims;
    const valid =
      ISSUERS.includes(claims.iss ?? '') &&
      claims.aud === options.clientId &&
      typeof claims.exp === 'number' &&
      claims.exp * 1000 > Date.now() &&
      typeof claims.sub === 'string' &&
      typeof claims.email === 'string';
    if (!valid) throw new Error('Google sent an identity that does not match this app.');
    return {
      sub: claims.sub!,
      email: claims.email!.toLowerCase(),
      emailVerified: claims.email_verified === true || claims.email_verified === 'true',
      name: typeof claims.name === 'string' ? claims.name : null,
    };
  }

  return {
    authorizationUrl({ state, codeChallenge }) {
      const url = new URL(AUTHORIZE);
      url.search = new URLSearchParams({
        client_id: options.clientId,
        redirect_uri: options.redirectUri,
        response_type: 'code',
        scope: 'openid email profile',
        state,
        code_challenge: codeChallenge,
        code_challenge_method: 'S256',
        prompt: 'select_account',
      }).toString();
      return url.toString();
    },

    async exchange(code, codeVerifier) {
      const response = await send(TOKEN, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code,
          code_verifier: codeVerifier,
          client_id: options.clientId,
          client_secret: options.clientSecret,
          redirect_uri: options.redirectUri,
        }).toString(),
        signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok) throw new Error(`Google refused the sign-in (${response.status}).`);
      const body = (await response.json()) as { id_token?: unknown };
      return readClaims(body.id_token);
    },
  };
}
