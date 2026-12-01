/** Admin accounts, sign-in, session limits, lockout, audit and separation from customers. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { admin, ADMIN_ACCOUNT, Browser, createHarness, customer, WEB, type Harness } from './helpers';

let harness: Harness;
beforeAll(async () => {
  harness = await createHarness();
});
beforeEach(() => harness.reset());
afterAll(() => harness.close());

const signIn = (password: string, browser = new Browser(harness, 'admin'), email = ADMIN_ACCOUNT.email) =>
  browser.post('/auth/admin/login', { email, password });

describe('admin accounts', () => {
  it('are created only through the command line, with a long password', async () => {
    await expect(harness.services.identity.createAdmin({ ...ADMIN_ACCOUNT, password: 'short' })).rejects.toThrow();
    await harness.services.identity.createAdmin(ADMIN_ACCOUNT);
    await expect(harness.services.identity.createAdmin(ADMIN_ACCOUNT)).rejects.toThrow(/already exists/);
    const [row] = await harness.sql<{ role: string; mobile_e164: null }>('SELECT * FROM users');
    expect(row).toMatchObject({ role: 'admin', mobile_e164: null });
    expect(await harness.sql("SELECT 1 FROM audit_logs WHERE action = 'admin.created'")).toHaveLength(1);
    expect((await new Browser(harness, 'admin').post('/auth/admin/register', ADMIN_ACCOUNT)).status).toBe(404);
  });

  it('get a new password only from the command line, which signs them out and unlocks them', async () => {
    const { browser } = await admin(harness);
    await harness.sql("UPDATE users SET locked_until = now() + interval '1 hour', failed_login_count = 5");
    await harness.services.identity.resetAdminPassword(ADMIN_ACCOUNT.email, 'a-different-long-password');
    expect((await browser.get('/auth/admin/me')).status).toBe(401);
    expect((await signIn(ADMIN_ACCOUNT.password)).status).toBe(401);
    expect((await signIn('a-different-long-password')).status).toBe(200);
    await expect(
      harness.services.identity.resetAdminPassword('nobody@example.com', 'a-different-long-password'),
    ).rejects.toThrow(/No admin/);
  });
});

describe('admin sign-in', () => {
  it('uses its own cookies and records the sign-in and sign-out', async () => {
    const { browser, id } = await admin(harness);
    const cookie = browser.cookies.get('nat_admin_session')!;
    expect(cookie.attributes).toContain('HttpOnly');
    expect(cookie.attributes).toContain('SameSite=Lax');
    expect(browser.cookie('nat_session')).toBeUndefined();
    expect((await browser.get('/auth/admin/me')).body.data).toMatchObject({ id, role: 'admin' });

    expect((await browser.raw('post', '/auth/admin/logout').set('Origin', WEB)).status).toBe(403);
    expect((await browser.post('/auth/admin/logout')).status).toBe(204);
    const replay = new Browser(harness, 'admin');
    replay.setCookie('nat_admin_session', cookie.value);
    expect((await replay.get('/auth/admin/me')).status).toBe(401);

    const actions = await harness.sql<{ action: string; ip_hash: string | null; actor_role: string }>(
      "SELECT action, ip_hash, actor_role FROM audit_logs WHERE action LIKE 'auth.admin%' ORDER BY created_at",
    );
    expect(actions.map((item) => item.action)).toEqual(['auth.admin.login', 'auth.admin.logout']);
    expect(actions[0]!.actor_role).toBe('admin');
    expect(actions[0]!.ip_hash).toBeTruthy();
    expect(actions[0]!.ip_hash).not.toContain(browser.address);
  });

  it('keeps customers and admins apart', async () => {
    const owner = await admin(harness);
    const shopper = await customer(harness);

    // Customer details at the admin door, and the other way round.
    expect((await signIn(shopper.details.password, undefined, shopper.details.email)).status).toBe(401);
    await harness.sql("UPDATE users SET mobile_e164 = '+919000000001' WHERE role = 'admin'");
    const customerDoor = await new Browser(harness).post('/auth/login', {
      mobile: '9000000001',
      password: owner.account.password,
    });
    expect(customerDoor.status).toBe(401);

    // No session at all.
    expect((await new Browser(harness, 'admin').get('/auth/admin/me')).status).toBe(401);
    // A customer's own cookie is not read on admin routes.
    expect((await shopper.browser.get('/auth/admin/me')).status).toBe(401);
    // A customer token put into the admin cookie is the wrong role.
    const disguised = new Browser(harness, 'admin');
    disguised.setCookie('nat_admin_session', shopper.browser.cookie('nat_session')!);
    expect((await disguised.get('/auth/admin/me')).status).toBe(403);
    expect((await disguised.post('/auth/admin/logout')).status).toBe(403);
    // An admin token put into the customer cookie is the wrong role too.
    const reversed = new Browser(harness);
    reversed.setCookie('nat_session', owner.browser.cookie('nat_admin_session')!);
    expect((await reversed.get('/auth/me')).status).toBe(403);
    expect((await reversed.get('/me/addresses')).status).toBe(403);
    // Both sessions still work where they belong.
    expect((await owner.browser.get('/auth/admin/me')).status).toBe(200);
    expect((await shopper.browser.get('/auth/me')).status).toBe(200);
  });

  it('needs a CSRF token', async () => {
    await harness.services.identity.createAdmin(ADMIN_ACCOUNT);
    const response = await new Browser(harness, 'admin')
      .raw('post', '/auth/admin/login')
      .send({ email: ADMIN_ACCOUNT.email, password: ADMIN_ACCOUNT.password });
    expect(response.status).toBe(403);
    expect(response.body.error.code).toBe('CSRF_INVALID');
  });

  it('checks the input', async () => {
    expect((await signIn('', undefined, 'bad')).status).toBe(400);
  });

  it('allows five wrong tries in 15 minutes for one address and email', async () => {
    await harness.services.identity.createAdmin(ADMIN_ACCOUNT);
    const browser = new Browser(harness, 'admin');
    for (let index = 0; index < 5; index += 1) expect((await signIn('wrong', browser)).status).toBe(401);
    expect((await signIn(ADMIN_ACCOUNT.password, browser)).status).toBe(429);
  });

  it('limits one address more strictly than the customer sign-in', async () => {
    const browser = new Browser(harness, 'admin');
    for (let index = 0; index < 15; index += 1) {
      expect((await signIn('wrong', browser, `guess${index}@example.com`)).status).toBe(401);
    }
    expect((await signIn('wrong', browser, 'guess99@example.com')).status).toBe(429);
  });

  it('pauses the account longer after each further five wrong tries', async () => {
    await harness.services.identity.createAdmin(ADMIN_ACCOUNT);
    const minutesLocked = async () => {
      const [row] = await harness.sql<{ minutes: number }>(
        'SELECT round(extract(epoch FROM locked_until - now()) / 60)::int AS minutes FROM users',
      );
      return row!.minutes;
    };
    const fiveWrong = async () => {
      for (let index = 0; index < 5; index += 1) expect((await signIn('wrong')).status).toBe(401);
    };

    await fiveWrong();
    expect(await minutesLocked()).toBe(15);
    const refused = await signIn(ADMIN_ACCOUNT.password);
    const unknown = await signIn('wrong', undefined, 'nobody@example.com');
    expect(refused.status).toBe(401);
    expect(refused.body.error.message).toBe(unknown.body.error.message);
    // Tries during the pause do not add to it.
    expect(await minutesLocked()).toBe(15);

    await harness.sql("UPDATE users SET locked_until = now() - interval '1 second'");
    await fiveWrong();
    expect(await minutesLocked()).toBe(30);

    await harness.sql("UPDATE users SET locked_until = now() - interval '1 second'");
    expect((await signIn(ADMIN_ACCOUNT.password)).status).toBe(200);
    const [row] = await harness.sql('SELECT failed_login_count, locked_until FROM users');
    expect(row).toEqual({ failed_login_count: 0, locked_until: null });
    expect(await harness.sql("SELECT 1 FROM audit_logs WHERE action = 'auth.admin.login_failed'")).not.toHaveLength(0);
  });
});

describe('admin session limits', () => {
  it('lasts at most 8 hours from the start without use', async () => {
    await admin(harness);
    const [row] = await harness.sql<{ idle: number; absolute: number }>(
      `SELECT round(extract(epoch FROM expires_at - last_seen_at) / 3600)::int AS idle,
              round(extract(epoch FROM absolute_expires_at - last_seen_at) / 3600)::int AS absolute FROM sessions`,
    );
    expect(row).toEqual({ idle: 8, absolute: 24 });
  });

  it('ends after 8 hours without use', async () => {
    const { browser } = await admin(harness);
    await harness.sql(
      "UPDATE sessions SET last_seen_at = now() - interval '8 hours 1 second', expires_at = now() - interval '1 second'",
    );
    expect((await browser.get('/auth/admin/me')).status).toBe(401);
    expect(browser.cookie('nat_admin_session')).toBeUndefined();
  });

  it('moves the idle end while in use but ends 24 hours after sign-in', async () => {
    const { browser } = await admin(harness);
    await harness.sql(
      "UPDATE sessions SET last_seen_at = now() - interval '7 hours', expires_at = now() + interval '1 hour', absolute_expires_at = now() + interval '3 hours'",
    );
    expect((await browser.get('/auth/admin/me')).status).toBe(200);
    const [row] = await harness.sql<{ capped: boolean }>(
      "SELECT absolute_expires_at - expires_at BETWEEN interval '0' AND interval '1 second' AS capped FROM sessions",
    );
    expect(row!.capped).toBe(true);
    await harness.sql(
      "UPDATE sessions SET expires_at = now() - interval '1 second', absolute_expires_at = now() - interval '1 second'",
    );
    expect((await browser.get('/auth/admin/me')).status).toBe(401);
  });

  it('ends when the account is disabled', async () => {
    const { browser } = await admin(harness);
    await harness.sql("UPDATE users SET status = 'disabled'");
    expect((await browser.get('/auth/admin/me')).status).toBe(401);
  });
});
