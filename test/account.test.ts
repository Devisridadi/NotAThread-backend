/** Password reset and change, the profile and saved addresses. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { admin, Browser, createHarness, customer, person, WEB, type Harness } from './helpers';

let harness: Harness;
beforeAll(async () => {
  harness = await createHarness({ pollingIntervalSeconds: 0.5 });
  await harness.services.startJobs();
});
beforeEach(() => harness.reset());
afterAll(() => harness.close());

/** Waits for the worker to send an email, then returns the reset token in it. */
async function resetToken(index = 0): Promise<string> {
  await expect.poll(() => harness.outbox.length, { timeout: 15_000 }).toBeGreaterThan(index);
  const link = harness.outbox[index]!.text.match(/https?:\S+/)![0];
  const url = new URL(link);
  expect(`${url.origin}${url.pathname}`).toBe(`${WEB}/reset-password`);
  return new URLSearchParams(url.hash.slice(1)).get('token')!;
}

const forgot = (email: string) => new Browser(harness).post('/auth/password/forgot', { email });

describe('forgot and reset password', () => {
  it('answers the same for a known and an unknown email, and writes only to the known one', async () => {
    const { details } = await customer(harness);
    const unknown = await forgot('nobody@example.com');
    const known = await forgot(details.email.toUpperCase());
    expect(unknown.status).toBe(200);
    expect(known.status).toBe(200);
    expect(known.body.data).toEqual(unknown.body.data);
    await resetToken();
    expect(harness.outbox).toHaveLength(1);
    expect(harness.outbox[0]!.to).toBe(details.email);
  });

  it('stores only a hash of the link, and keeps the token out of the queue', async () => {
    const { details } = await customer(harness);
    await forgot(details.email);
    const token = await resetToken();
    const everything = await harness.sql<{ dump: string }>(
      `SELECT (SELECT json_agg(t) FROM password_reset_tokens t)::text
        || (SELECT json_agg(e) FROM email_deliveries e)::text
        || (SELECT coalesce(json_agg(j), '[]') FROM pgboss.job j)::text AS dump`,
    );
    expect(everything[0]!.dump).not.toContain(token);
    const [delivery] = await harness.sql<{ status: string; attempts: number; template: string }>(
      'SELECT status, attempts, template FROM email_deliveries',
    );
    expect(delivery).toEqual({ status: 'sent', attempts: 1, template: 'password_reset' });
  });

  it('sets the new password once and signs out every device', async () => {
    const { browser, details } = await customer(harness);
    await forgot(details.email);
    const token = await resetToken();

    const response = await new Browser(harness).post('/auth/password/reset', { token, password: 'brand-new-password' });
    expect(response.status).toBe(200);
    expect((await browser.get('/auth/me')).status).toBe(401);
    expect((await new Browser(harness).post('/auth/login', details)).status).toBe(401);
    expect(
      (await new Browser(harness).post('/auth/login', { mobile: details.mobile, password: 'brand-new-password' })).status,
    ).toBe(200);

    const again = await new Browser(harness).post('/auth/password/reset', { token, password: 'another-password-1' });
    expect(again.status).toBe(400);
    expect(again.body.error.details[0].field).toBe('token');
  });

  it('lets only one of two simultaneous uses of a link succeed', async () => {
    const { details } = await customer(harness);
    await forgot(details.email);
    const token = await resetToken();
    const results = await Promise.all(
      ['first-new-password', 'second-new-password'].map((password) =>
        new Browser(harness).post('/auth/password/reset', { token, password }),
      ),
    );
    expect(results.map((item) => item.status).sort()).toEqual([200, 400]);
  });

  it('refuses an expired link, an older link and an invented one', async () => {
    const { details } = await customer(harness);
    await forgot(details.email);
    const first = await resetToken(0);
    await forgot(details.email);
    const second = await resetToken(1);
    const reset = (token: string) =>
      new Browser(harness).post('/auth/password/reset', { token, password: 'brand-new-password' });

    expect((await reset(first)).status).toBe(400);
    expect((await reset('A'.repeat(43))).status).toBe(400);
    await harness.sql("UPDATE password_reset_tokens SET expires_at = now() - interval '1 second'");
    expect((await reset(second)).status).toBe(400);
    expect((await new Browser(harness).post('/auth/login', details)).status).toBe(200);
  });

  it('unlocks a locked account', async () => {
    const { details } = await customer(harness);
    await harness.sql("UPDATE users SET locked_until = now() + interval '15 minutes'");
    await forgot(details.email);
    const token = await resetToken();
    await new Browser(harness).post('/auth/password/reset', { token, password: 'brand-new-password' });
    const response = await new Browser(harness).post('/auth/login', {
      mobile: details.mobile,
      password: 'brand-new-password',
    });
    expect(response.status).toBe(200);
  });

  it('sends no link for the admin account', async () => {
    const { account } = await admin(harness);
    expect((await forgot(account.email)).status).toBe(200);
    expect(await harness.sql('SELECT 1 FROM password_reset_tokens')).toHaveLength(0);
  });

  it('allows three requests an hour for one email, from any address', async () => {
    for (let index = 0; index < 3; index += 1) expect((await forgot('same@example.com')).status).toBe(200);
    expect((await forgot('same@example.com')).status).toBe(429);
    expect((await forgot('other@example.com')).status).toBe(200);
  });

  it('allows five requests an hour from one address', async () => {
    const browser = new Browser(harness);
    for (let index = 0; index < 5; index += 1) {
      expect((await browser.post('/auth/password/forgot', { email: `a${index}@example.com` })).status).toBe(200);
    }
    expect((await browser.post('/auth/password/forgot', { email: 'a9@example.com' })).status).toBe(429);
  });

  it('checks the input', async () => {
    expect((await forgot('not-an-email')).status).toBe(400);
    const short = await new Browser(harness).post('/auth/password/reset', { token: 'A'.repeat(43), password: 'short' });
    expect(short.status).toBe(400);
  });
});

describe('change password', () => {
  it('checks the current password, signs out other devices and keeps this one', async () => {
    const { browser, details } = await customer(harness);
    const phone = new Browser(harness);
    await phone.post('/auth/login', details);

    const wrong = await browser.post('/me/password', { currentPassword: 'nope', newPassword: 'brand-new-password' });
    expect(wrong.status).toBe(400);
    expect(wrong.body.error.details[0].field).toBe('currentPassword');

    const before = browser.cookie('nat_session');
    const done = await browser.post('/me/password', {
      currentPassword: details.password,
      newPassword: 'brand-new-password',
    });
    expect(done.status).toBe(200);
    expect(browser.cookie('nat_session')).not.toBe(before);
    expect((await browser.get('/auth/me')).status).toBe(200);
    expect((await phone.get('/auth/me')).status).toBe(401);
    expect((await browser.patch('/me', { name: 'After change' })).status).toBe(200);
  });

  it('needs a session and a CSRF token', async () => {
    const body = { currentPassword: 'x', newPassword: 'brand-new-password' };
    expect((await new Browser(harness).post('/me/password', body)).status).toBe(401);
    const { browser } = await customer(harness);
    expect((await browser.raw('post', '/me/password').send(body)).status).toBe(403);
  });

  it('limits wrong guesses', async () => {
    const { browser } = await customer(harness);
    const guess = () => browser.post('/me/password', { currentPassword: 'nope', newPassword: 'brand-new-password' });
    for (let index = 0; index < 5; index += 1) expect((await guess()).status).toBe(400);
    expect((await guess()).status).toBe(429);
  });
});

describe('profile', () => {
  it('shows and changes the signed-in customer only', async () => {
    const first = await customer(harness);
    const second = await customer(harness);
    const response = await first.browser.patch('/me', {
      name: 'New Name',
      email: 'new@example.com',
      mobile: '9123456780',
      role: 'admin',
    });
    expect(response.body.data).toMatchObject({
      name: 'New Name',
      email: 'new@example.com',
      mobileE164: '+919123456780',
      role: 'customer',
    });
    expect((await first.browser.get('/me')).body.data.name).toBe('New Name');
    expect((await second.browser.get('/me')).body.data.name).toBe(second.details.name);
    const [audit] = await harness.sql<{ after: { changed: string[] } }>(
      "SELECT after FROM audit_logs WHERE action = 'account.profile_updated'",
    );
    expect(JSON.stringify(audit)).not.toContain('new@example.com');
  });

  it('refuses another account’s email or mobile', async () => {
    const first = await customer(harness);
    const second = await customer(harness);
    const email = await second.browser.patch('/me', { email: first.details.email });
    expect(email.status).toBe(409);
    expect(email.body.error.details[0].field).toBe('email');
    const mobile = await second.browser.patch('/me', { mobile: first.details.mobile });
    expect(mobile.body.error.details[0].field).toBe('mobile');
  });

  it('checks input, session, role and CSRF', async () => {
    const { browser } = await customer(harness);
    expect((await browser.patch('/me', { email: 'bad' })).status).toBe(400);
    expect((await browser.patch('/me', {})).status).toBe(400);
    expect((await new Browser(harness).get('/me')).status).toBe(401);
    expect((await new Browser(harness).patch('/me', { name: 'x' })).status).toBe(401);
    expect((await browser.raw('patch', '/me').send({ name: 'x' })).status).toBe(403);

    const owner = await admin(harness);
    const wrongRole = new Browser(harness);
    wrongRole.setCookie('nat_session', owner.browser.cookie('nat_admin_session')!);
    expect((await wrongRole.get('/me')).status).toBe(403);
    // The admin cookie itself is not read on customer pages.
    expect((await owner.browser.get('/me')).status).toBe(401);
  });
});

const ADDRESS = {
  label: 'Home',
  recipientName: 'Asha Rao',
  phone: '9876543210',
  line1: 'Flat 2, Lake View',
  line2: 'Beach Road',
  landmark: '',
  city: 'Visakhapatnam',
  state: 'Andhra Pradesh',
  pinCode: '530017',
};

describe('addresses', () => {
  it('adds, lists, changes and removes, with exactly one default', async () => {
    const { browser } = await customer(harness);
    const home = await browser.post('/me/addresses', ADDRESS);
    expect(home.status).toBe(201);
    expect(home.body.data).toMatchObject({ isDefault: true, phoneE164: '+919876543210', landmark: null });

    const work = await browser.post('/me/addresses', { ...ADDRESS, label: 'Work' });
    expect(work.body.data.isDefault).toBe(false);

    const moved = await browser.patch(`/me/addresses/${work.body.data.id}`, { isDefault: true });
    expect(moved.body.data).toMatchObject({ isDefault: true, line2: 'Beach Road' });
    const list = (await browser.get('/me/addresses')).body.data as { label: string; isDefault: boolean }[];
    expect(list.map((item) => [item.label, item.isDefault])).toEqual([['Work', true], ['Home', false]]);

    // The default cannot simply be switched off.
    const off = await browser.patch(`/me/addresses/${work.body.data.id}`, { isDefault: false });
    expect(off.body.data.isDefault).toBe(true);

    const cleared = await browser.patch(`/me/addresses/${home.body.data.id}`, { line2: '' });
    expect(cleared.body.data.line2).toBeNull();

    expect((await browser.delete(`/me/addresses/${work.body.data.id}`)).status).toBe(204);
    const left = (await browser.get('/me/addresses')).body.data;
    expect(left).toHaveLength(1);
    expect(left[0].isDefault).toBe(true);
  });

  it('keeps one default when several are added at once', async () => {
    const { browser } = await customer(harness);
    await browser.csrf();
    await Promise.all([1, 2, 3, 4].map(() => browser.post('/me/addresses', { ...ADDRESS, isDefault: true })));
    expect(await harness.sql('SELECT 1 FROM addresses WHERE is_default')).toHaveLength(1);
  });

  it('answers "not found" for another customer’s address and leaves it unchanged', async () => {
    const owner = await customer(harness);
    const other = await customer(harness);
    const mine = (await owner.browser.post('/me/addresses', ADDRESS)).body.data;

    expect((await other.browser.get('/me/addresses')).body.data).toEqual([]);
    expect((await other.browser.patch(`/me/addresses/${mine.id}`, { label: 'Taken' })).status).toBe(404);
    expect((await other.browser.delete(`/me/addresses/${mine.id}`)).status).toBe(404);
    expect((await other.browser.delete('/me/addresses/not-an-id')).status).toBe(404);
    expect((await owner.browser.get('/me/addresses')).body.data).toEqual([mine]);
  });

  it('checks input and stops at twenty', async () => {
    const { browser } = await customer(harness);
    const bad = await browser.post('/me/addresses', { ...ADDRESS, pinCode: '12', phone: '1', city: '' });
    expect(bad.status).toBe(400);
    expect(bad.body.error.details.map((item: { field: string }) => item.field).sort()).toEqual([
      'city', 'phone', 'pinCode',
    ]);
    for (let index = 0; index < 20; index += 1) await browser.post('/me/addresses', ADDRESS);
    expect((await browser.post('/me/addresses', ADDRESS)).status).toBe(409);
  });

  it('needs a customer session and a CSRF token', async () => {
    const visitor = new Browser(harness);
    expect((await visitor.get('/me/addresses')).status).toBe(401);
    expect((await visitor.post('/me/addresses', ADDRESS)).status).toBe(401);
    const { browser } = await customer(harness, person());
    expect((await browser.raw('post', '/me/addresses').send(ADDRESS)).status).toBe(403);
  });
});
