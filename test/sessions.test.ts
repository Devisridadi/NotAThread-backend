/** Registration, customer sign-in, sessions, CSRF, lockout and rate limits. */
import { sha256 } from '../src/core/crypto/crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Browser, createHarness, customer, person, WEB, type Harness } from './helpers';

let harness: Harness;
beforeAll(async () => {
  harness = await createHarness();
});
beforeEach(() => harness.reset());
afterAll(() => harness.close());

describe('register', () => {
  it('creates a customer, starts a session and stores only hashes', async () => {
    const details = person();
    const browser = new Browser(harness);
    const response = await browser.post('/auth/register', details);

    expect(response.status).toBe(201);
    expect(response.body.data).toMatchObject({
      role: 'customer',
      email: details.email,
      mobileE164: `+91${details.mobile}`,
      hasPassword: true,
      hasGoogle: false,
    });
    expect(response.body.data).not.toHaveProperty('passwordHash');

    const session = browser.cookies.get('nat_session')!;
    expect(session.attributes).toContain('HttpOnly');
    expect(session.attributes).toContain('SameSite=Lax');
    expect(session.attributes).toContain('Path=/');
    expect(browser.cookies.get('nat_csrf')!.attributes).not.toContain('HttpOnly');

    const [row] = await harness.sql<{ password_hash: string }>('SELECT password_hash FROM users');
    expect(row!.password_hash).toMatch(/^\$argon2id\$v=19\$m=19456,(t=2,p=1|p=1,t=2)/);
    const [stored] = await harness.sql<{ id: string }>('SELECT id FROM sessions');
    expect(stored!.id).toBe(sha256(session.value));
    expect(stored!.id).not.toBe(session.value);
    const audit = await harness.sql<{ action: string }>('SELECT action FROM audit_logs');
    expect(audit.map((item) => item.action)).toEqual(['auth.register']);

    expect((await browser.get('/auth/me')).body.data.email).toBe(details.email);
  });

  it('lists the fields that are wrong', async () => {
    const response = await new Browser(harness).post('/auth/register', {
      name: '',
      email: 'nope',
      mobile: '12',
      password: 'short',
    });
    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('VALIDATION_ERROR');
    expect(response.body.error.details.map((item: { field: string }) => item.field).sort()).toEqual([
      'email', 'mobile', 'name', 'password',
    ]);
  });

  it('ignores a role sent by the visitor', async () => {
    const response = await new Browser(harness).post('/auth/register', { ...person(), role: 'admin' });
    expect(response.body.data.role).toBe('customer');
  });

  it('gives the same answer for a used email and a used mobile number', async () => {
    const first = person();
    await customer(harness, first);
    const sameEmail = await new Browser(harness).post('/auth/register', person({ email: first.email.toUpperCase() }));
    const sameMobile = await new Browser(harness).post('/auth/register', person({ mobile: `+91${first.mobile}` }));
    expect(sameEmail.status).toBe(409);
    expect(sameMobile.status).toBe(409);
    expect(sameEmail.body.error.message).toBe(sameMobile.body.error.message);
    expect(sameEmail.body.error.details).toBeUndefined();
  });

  it('allows ten registrations an hour from one address', async () => {
    const browser = new Browser(harness);
    for (let index = 0; index < 10; index += 1) {
      browser.cookies.clear();
      expect((await browser.post('/auth/register', person())).status).toBe(201);
    }
    browser.cookies.clear();
    const refused = await browser.post('/auth/register', person());
    expect(refused.status).toBe(429);
    expect(refused.headers['retry-after']).toBeDefined();
  });
});

describe('CSRF', () => {
  it('refuses a change without a token, with a made-up token or with a mismatched one', async () => {
    const browser = new Browser(harness);
    const none = await browser.raw('post', '/auth/register').send(person());
    expect(none.status).toBe(403);
    expect(none.body.error.code).toBe('CSRF_INVALID');

    browser.setCookie('nat_csrf', 'made.up');
    const forged = await browser.raw('post', '/auth/register').set('X-CSRF-Token', 'made.up').send(person());
    expect(forged.status).toBe(403);

    await browser.refreshCsrf();
    const mismatched = await browser.raw('post', '/auth/register').set('X-CSRF-Token', 'other').send(person());
    expect(mismatched.status).toBe(403);
    expect(await harness.sql('SELECT 1 FROM users')).toHaveLength(0);
  });

  it('refuses another session’s token, and the token from before signing in', async () => {
    const stranger = new Browser(harness);
    const anonymous = await stranger.csrf();
    const { browser } = await customer(harness);

    browser.setCookie('nat_csrf', anonymous);
    const response = await browser.patch('/me', { name: 'Changed' });
    expect(response.status).toBe(403);

    const other = await customer(harness);
    browser.setCookie('nat_csrf', other.browser.cookie('nat_csrf')!);
    expect((await browser.patch('/me', { name: 'Changed' })).status).toBe(403);

    await browser.refreshCsrf();
    expect((await browser.patch('/me', { name: 'Changed' })).status).toBe(200);
  });
});

describe('sign in', () => {
  it('signs in with mobile and password and replaces the old session', async () => {
    const { browser, details } = await customer(harness);
    const before = browser.cookie('nat_session')!;
    const response = await browser.post('/auth/login', { mobile: details.mobile, password: details.password });
    expect(response.status).toBe(200);
    expect(browser.cookie('nat_session')).not.toBe(before);

    const old = new Browser(harness);
    old.setCookie('nat_session', before);
    expect((await old.get('/auth/me')).status).toBe(401);
  });

  it('answers an unknown number and a wrong password in the same words', async () => {
    const { details } = await customer(harness);
    const wrong = await new Browser(harness).post('/auth/login', { mobile: details.mobile, password: 'not-it-at-all' });
    const unknown = await new Browser(harness).post('/auth/login', { mobile: '9000000009', password: 'not-it-at-all' });
    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(wrong.body.error.message).toBe(unknown.body.error.message);
    expect(wrong.headers['set-cookie']?.toString() ?? '').not.toContain('nat_session=');
  });

  it('refuses a disabled account in the same words', async () => {
    const { details } = await customer(harness);
    await harness.sql("UPDATE users SET status = 'disabled'");
    const response = await new Browser(harness).post('/auth/login', details);
    expect(response.status).toBe(401);
  });

  it('locks the account for 15 minutes after ten wrong tries in a row', async () => {
    const { details } = await customer(harness);
    const attempt = (password: string) =>
      // A new address each time: this is the account's own lock, not the address limit.
      new Browser(harness).post('/auth/login', { mobile: details.mobile, password });

    for (let index = 0; index < 10; index += 1) expect((await attempt('wrong-password')).status).toBe(401);
    const [row] = await harness.sql<{ locked_until: Date }>('SELECT locked_until FROM users');
    const minutes = (row!.locked_until.getTime() - Date.now()) / 60_000;
    expect(minutes).toBeGreaterThan(14);
    expect(minutes).toBeLessThanOrEqual(15);

    const locked = await attempt(details.password);
    const unknown = await new Browser(harness).post('/auth/login', { mobile: '9000000009', password: 'x' });
    expect(locked.status).toBe(401);
    expect(locked.body.error.message).toBe(unknown.body.error.message);
    const actions = await harness.sql("SELECT 1 FROM audit_logs WHERE action = 'auth.account_locked'");
    expect(actions).toHaveLength(1);

    await harness.sql("UPDATE users SET locked_until = now() - interval '1 second'");
    expect((await attempt(details.password)).status).toBe(200);
  });

  it('starts counting again after a correct sign-in', async () => {
    const { details } = await customer(harness);
    for (let index = 0; index < 9; index += 1) {
      await new Browser(harness).post('/auth/login', { mobile: details.mobile, password: 'wrong' });
    }
    await new Browser(harness).post('/auth/login', details);
    await new Browser(harness).post('/auth/login', { mobile: details.mobile, password: 'wrong' });
    const [row] = await harness.sql<{ failed_login_count: number; locked_until: Date | null }>(
      'SELECT failed_login_count, locked_until FROM users',
    );
    expect(row).toEqual({ failed_login_count: 1, locked_until: null });
  });

  it('allows five wrong tries in 15 minutes for one address and number, however it is written', async () => {
    const { details } = await customer(harness);
    const browser = new Browser(harness);
    const forms = [details.mobile, `+91${details.mobile}`, `${details.mobile.slice(0, 5)} ${details.mobile.slice(5)}`];
    for (let index = 0; index < 5; index += 1) {
      const response = await browser.post('/auth/login', { mobile: forms[index % 3], password: 'wrong' });
      expect(response.status).toBe(401);
    }
    const refused = await browser.post('/auth/login', { mobile: details.mobile, password: details.password });
    expect(refused.status).toBe(429);
    expect(refused.body.error.code).toBe('RATE_LIMITED');
    // Another address is not affected.
    expect((await new Browser(harness).post('/auth/login', details)).status).toBe(200);
  });

  it('does not count successful sign-ins against the limit', async () => {
    const { details } = await customer(harness);
    const browser = new Browser(harness);
    for (let index = 0; index < 8; index += 1) {
      expect((await browser.post('/auth/login', details)).status).toBe(200);
    }
  });
});

describe('sessions', () => {
  it('answers 401 without a session', async () => {
    const response = await new Browser(harness).get('/auth/me');
    expect(response.status).toBe(401);
    expect(response.body.error.code).toBe('UNAUTHENTICATED');
  });

  it('ends the session on sign-out', async () => {
    const { browser } = await customer(harness);
    const token = browser.cookie('nat_session')!;
    const response = await browser.post('/auth/logout');
    expect(response.status).toBe(204);
    expect(browser.cookie('nat_session')).toBeUndefined();
    expect(browser.cookie('nat_csrf')).toBeUndefined();

    const replay = new Browser(harness);
    replay.setCookie('nat_session', token);
    expect((await replay.get('/auth/me')).status).toBe(401);
  });

  it('needs the CSRF token to sign out a live session, and allows signing out when there is none', async () => {
    const { browser } = await customer(harness);
    const refused = await browser.raw('post', '/auth/logout').set('Origin', WEB);
    expect(refused.status).toBe(403);
    expect((await browser.get('/auth/me')).status).toBe(200);
    expect((await new Browser(harness).raw('post', '/auth/logout')).status).toBe(204);
  });

  it('clears the cookie of an expired or revoked session', async () => {
    const { browser } = await customer(harness);
    await harness.sql(
      "UPDATE sessions SET last_seen_at = now() - interval '31 days', expires_at = now() - interval '1 day'",
    );
    const response = await browser.get('/auth/me');
    expect(response.status).toBe(401);
    expect(browser.cookie('nat_session')).toBeUndefined();
  });

  it('moves the end of a customer session while it is used', async () => {
    const { browser } = await customer(harness);
    await harness.sql(
      "UPDATE sessions SET last_seen_at = now() - interval '2 days', expires_at = now() + interval '28 days'",
    );
    const response = await browser.get('/auth/me');
    expect(response.status).toBe(200);
    expect(String(response.headers['set-cookie'])).toContain('nat_session=');
    const [row] = await harness.sql<{ expires_at: Date }>('SELECT expires_at FROM sessions');
    expect((row!.expires_at.getTime() - Date.now()) / 86_400_000).toBeGreaterThan(29.9);
    // The page that is open can still make changes.
    expect((await browser.patch('/me', { name: 'Still here' })).status).toBe(200);
  });

  it('never extends past the absolute limit', async () => {
    const { browser } = await customer(harness);
    await harness.sql(
      "UPDATE sessions SET last_seen_at = now() - interval '2 days', expires_at = now() + interval '1 hour', absolute_expires_at = now() + interval '2 hours'",
    );
    await browser.get('/auth/me');
    const [row] = await harness.sql<{ expires_at: Date; absolute_expires_at: Date }>('SELECT * FROM sessions');
    expect(row!.expires_at.getTime()).toBeLessThanOrEqual(row!.absolute_expires_at.getTime());
  });
});
