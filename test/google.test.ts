/** Google sign-in with a stand-in for Google, and the real client against a stand-in network. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { sha256Base64Url } from '../src/core/crypto/crypto';
import { createGoogleClient } from '../src/modules/identity/identity.google-client';
import { admin, Browser, createHarness, customer, fakeGoogle, person, WEB, type Harness } from './helpers';

const google = fakeGoogle();
let harness: Harness;
let withoutKeys: Harness;
beforeAll(async () => {
  harness = await createHarness({ googleClient: google });
  withoutKeys = await createHarness({}, { GOOGLE_CLIENT_ID: '', GOOGLE_CLIENT_SECRET: '' });
});
beforeEach(async () => {
  await harness.reset();
  google.fail = false;
  google.calls.length = 0;
  Object.assign(google.profile, {
    sub: 'google-sub-1',
    email: 'gita@example.com',
    emailVerified: true,
    name: 'Gita Google',
  });
});
afterAll(async () => {
  await harness.close();
  await withoutKeys.close();
});

const location = (response: { headers: Record<string, unknown> }) => new URL(String(response.headers.location));

/** Goes to Google and comes back, as a browser would. */
async function roundTrip(browser = new Browser(harness), next?: string) {
  const start = await browser.get(`/auth/google/start${next ? `?next=${encodeURIComponent(next)}` : ''}`);
  const state = location(start).searchParams.get('state')!;
  const back = await browser.get(`/auth/google/callback?code=the-code&state=${state}`);
  return { browser, start, back, target: location(back) };
}

describe('without Google keys', () => {
  it('says the option is off and sends the browser back to sign-in, not to an error', async () => {
    const browser = new Browser(withoutKeys);
    expect((await browser.get('/auth/providers')).body.data).toEqual({ google: false });
    for (const path of ['/auth/google/start', '/auth/google/callback?code=x&state=y']) {
      const response = await browser.get(path);
      expect(response.status).toBe(302);
      expect(location(response).pathname).toBe('/login');
      expect(location(response).searchParams.get('google')).toBe('unavailable');
    }
  });

  it('switches on when both keys are set', async () => {
    const keyed = await createHarness({}, { GOOGLE_CLIENT_ID: 'client-id', GOOGLE_CLIENT_SECRET: 'client-secret' });
    const browser = new Browser(keyed);
    expect((await browser.get('/auth/providers')).body.data).toEqual({ google: true });
    const url = location(await browser.get('/auth/google/start'));
    expect(url.origin).toBe('https://accounts.google.com');
    expect(url.searchParams.get('client_id')).toBe('client-id');
    await keyed.close();
  });
});

describe('Google sign-in', () => {
  it('starts with state and a PKCE challenge kept in a short-lived cookie', async () => {
    const browser = new Browser(harness);
    const response = await browser.get('/auth/google/start');
    expect(response.status).toBe(302);
    const cookie = browser.cookies.get('nat_oauth')!;
    expect(cookie.attributes).toContain('HttpOnly');
    expect(cookie.path).toBe('/api/v1/auth/google');
    expect(cookie.value).not.toContain(location(response).searchParams.get('state')!);
  });

  it('creates a customer and asks for a mobile number', async () => {
    const { browser, start, target } = await roundTrip(undefined, '/checkout');
    expect(google.calls).toHaveLength(1);
    // The verifier sent to Google matches the challenge sent at the start.
    expect(sha256Base64Url(google.calls[0]!.codeVerifier)).toBe(location(start).searchParams.get('code_challenge'));
    expect(target.origin).toBe(WEB);
    expect(`${target.pathname}${target.search}`).toBe('/login?step=add-mobile&next=%2Fcheckout');
    const me = (await browser.get('/auth/me')).body.data;
    expect(me).toMatchObject({ email: 'gita@example.com', mobileE164: null, hasGoogle: true, hasPassword: false });
    expect(browser.cookie('nat_oauth')).toBeUndefined();

    const added = await browser.patch('/me', { mobile: '9012345678' });
    expect(added.body.data.mobileE164).toBe('+919012345678');
  });

  it('signs a returning Google user in and goes to the page asked for', async () => {
    const first = await roundTrip();
    await first.browser.patch('/me', { mobile: '9012345678' });
    const again = await roundTrip(undefined, '/account/addresses');
    expect(again.target.toString()).toBe(`${WEB}/account/addresses`);
    expect(await harness.sql('SELECT 1 FROM users')).toHaveLength(1);
  });

  it.each(['https://evil.example', '//evil.example', '/..//evil.example'])(
    'never goes to another site (%s)',
    async (next) => {
      const first = await roundTrip();
      await first.browser.patch('/me', { mobile: '9012345678' });
      const again = await roundTrip(undefined, next);
      expect(again.target.toString()).toBe(`${WEB}/home`);
    },
  );

  it('asks for the password before linking to an account with the same email', async () => {
    const existing = await customer(harness, person({ email: 'gita@example.com' }));
    const { browser, target } = await roundTrip(undefined, '/cart');
    expect(target.searchParams.get('step')).toBe('link-google');
    expect(browser.cookie('nat_session')).toBeUndefined();
    expect((await browser.get('/auth/me')).status).toBe(401);

    const wrong = await browser.post('/auth/google/link', { password: 'not-the-password' });
    expect(wrong.status).toBe(401);
    expect(await harness.sql('SELECT 1 FROM users WHERE google_sub IS NOT NULL')).toHaveLength(0);

    const linked = await browser.post('/auth/google/link', { password: existing.details.password });
    expect(linked.status).toBe(200);
    expect(linked.body.data).toMatchObject({ id: existing.user.id, hasGoogle: true, hasPassword: true });
    expect((await browser.get('/auth/me')).status).toBe(200);
    expect(browser.cookie('nat_google_link')).toBeUndefined();
    expect(await harness.sql("SELECT 1 FROM audit_logs WHERE action = 'auth.google_linked'")).toHaveLength(1);

    const later = await roundTrip();
    expect(later.target.toString()).toBe(`${WEB}/home`);
  });

  it('refuses to link without having come from Google, or without a CSRF token', async () => {
    await customer(harness, person({ email: 'gita@example.com' }));
    const cold = await new Browser(harness).post('/auth/google/link', { password: 'x' });
    expect(cold.status).toBe(401);
    const { browser } = await roundTrip();
    expect((await browser.raw('post', '/auth/google/link').send({ password: 'x' })).status).toBe(403);
  });

  it('limits password guesses while linking', async () => {
    await customer(harness, person({ email: 'gita@example.com' }));
    const { browser } = await roundTrip();
    for (let index = 0; index < 5; index += 1) {
      expect((await browser.post('/auth/google/link', { password: 'wrong' })).status).toBe(401);
    }
    expect((await browser.post('/auth/google/link', { password: 'wrong' })).status).toBe(429);
  });

  it('refuses a wrong or missing state, and a callback without the cookie', async () => {
    const browser = new Browser(harness);
    await browser.get('/auth/google/start');
    const wrong = await browser.get('/auth/google/callback?code=c&state=wrong');
    expect(location(wrong).searchParams.get('google')).toBe('failed');
    const start = await browser.get('/auth/google/start');
    const state = location(start).searchParams.get('state')!;
    const stranger = await new Browser(harness).get(`/auth/google/callback?code=c&state=${state}`);
    expect(location(stranger).searchParams.get('google')).toBe('failed');
    expect(google.calls).toHaveLength(0);
    expect(await harness.sql('SELECT 1 FROM users')).toHaveLength(0);
  });

  it('handles cancel, refusal and an unverified email calmly', async () => {
    const browser = new Browser(harness);
    const start = await browser.get('/auth/google/start');
    const state = location(start).searchParams.get('state')!;
    const cancelled = await browser.get(`/auth/google/callback?error=access_denied&state=${state}`);
    expect(location(cancelled).searchParams.get('google')).toBe('cancelled');

    google.fail = true;
    expect((await roundTrip()).target.searchParams.get('google')).toBe('failed');
    google.fail = false;
    google.profile.emailVerified = false;
    expect((await roundTrip()).target.searchParams.get('google')).toBe('failed');
    expect(await harness.sql('SELECT 1 FROM users')).toHaveLength(0);
  });

  it('never signs in or links the admin account', async () => {
    await admin(harness);
    google.profile.email = 'owner@example.com';
    const { browser, target } = await roundTrip();
    expect(target.searchParams.get('google')).toBe('failed');
    expect(browser.cookie('nat_session')).toBeUndefined();
    expect(browser.cookie('nat_google_link')).toBeUndefined();
  });

  it('tells a Google-only account to set a password instead of linking a second Google account', async () => {
    await roundTrip();
    google.profile.sub = 'google-sub-2';
    expect((await roundTrip()).target.searchParams.get('google')).toBe('reset-password');
  });
});

describe('the Google client', () => {
  const token = (claims: object) => `x.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.y`;
  const good = {
    iss: 'https://accounts.google.com',
    aud: 'client-id',
    exp: Math.floor(Date.now() / 1000) + 600,
    sub: '123',
    email: 'Gita@Example.com',
    email_verified: true,
    name: 'Gita',
  };
  const client = (claims: object, status = 200) => {
    const sent: URLSearchParams[] = [];
    const made = createGoogleClient({
      clientId: 'client-id',
      clientSecret: 'client-secret',
      redirectUri: `${WEB}/api/v1/auth/google/callback`,
      fetch: async (_url, init) => {
        sent.push(new URLSearchParams(String(init?.body)));
        return new Response(JSON.stringify({ id_token: token(claims) }), { status });
      },
    });
    return { made, sent };
  };

  it('asks for the profile with PKCE', () => {
    const url = new URL(client(good).made.authorizationUrl({ state: 's', codeChallenge: 'c' }));
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      response_type: 'code',
      scope: 'openid email profile',
      state: 's',
      code_challenge: 'c',
      code_challenge_method: 'S256',
      redirect_uri: `${WEB}/api/v1/auth/google/callback`,
    });
    expect(url.toString()).not.toContain('client-secret');
  });

  it('sends the verifier and reads the profile', async () => {
    const { made, sent } = client(good);
    await expect(made.exchange('code', 'verifier')).resolves.toEqual({
      sub: '123',
      email: 'gita@example.com',
      emailVerified: true,
      name: 'Gita',
    });
    expect(sent[0]!.get('code_verifier')).toBe('verifier');
    expect(sent[0]!.get('grant_type')).toBe('authorization_code');
  });

  it.each([
    ['another app', { aud: 'someone-else' }],
    ['another issuer', { iss: 'https://evil.example' }],
    ['an old token', { exp: 1 }],
    ['no email', { email: undefined }],
  ])('refuses an identity for %s', async (_name, change) => {
    await expect(client({ ...good, ...change }).made.exchange('code', 'v')).rejects.toThrow();
  });

  it('refuses when Google refuses', async () => {
    await expect(client(good, 400).made.exchange('code', 'v')).rejects.toThrow(/refused/);
  });
});
