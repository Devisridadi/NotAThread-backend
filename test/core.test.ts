/** Settings, logging, safe paths, sealing and input rules. No database needed. */
import { loginSchema, mobileSchema, profileSchema, registerSchema, addressUpdateSchema } from '@nat/contracts/identity/schemas';
import { safeInternalPath } from '@nat/contracts/safe-path';
import { describe, expect, it } from 'vitest';
import { loadEnv } from '../src/core/config/env';
import { createSealer } from '../src/core/crypto/crypto';
import { createEmailTransport } from '../src/core/email/transport';
import { createLogger, describeError } from '../src/core/logger/logger';
import { can } from '../src/core/rbac/permissions';

const base = {
  DATABASE_URL: 'postgres://a:b@localhost:5432/x',
  SESSION_SECRET: 's'.repeat(32),
  CSRF_SECRET: 'c'.repeat(32),
};

describe('settings', () => {
  it('fills the local defaults and treats empty values as unset', () => {
    const env = loadEnv({ ...base, GOOGLE_CLIENT_ID: '', SMTP_HOST: '' });
    expect(env.PORT).toBe(4000);
    expect(env.GOOGLE_CLIENT_ID).toBeUndefined();
    expect(env.GOOGLE_REDIRECT_URI).toBe('http://localhost:3000/api/v1/auth/google/callback');
    expect(env.SESSION_IDLE_ADMIN_MINUTES).toBe(480);
    expect(env.SESSION_ABSOLUTE_ADMIN_HOURS).toBe(24);
  });

  it('refuses missing or short secrets without repeating any value', () => {
    expect(() => loadEnv({ ...base, SESSION_SECRET: 'too-short-secret' })).toThrow(/SESSION_SECRET/);
    expect(() => loadEnv({ ...base, SESSION_SECRET: 'too-short-secret' })).not.toThrow(/too-short-secret/);
    expect(() => loadEnv({})).toThrow(/DATABASE_URL/);
  });

  it('needs the public addresses in production', () => {
    expect(() => loadEnv({ ...base, NODE_ENV: 'production' })).toThrow(/APP_BASE_URL: required in production/);
  });

  it('needs both Google keys or neither', () => {
    expect(() => loadEnv({ ...base, GOOGLE_CLIENT_ID: 'id' })).toThrow(/set both/);
  });

  it('does not allow longer admin sessions than 8 hours idle and 24 hours in all', () => {
    expect(() => loadEnv({ ...base, SESSION_IDLE_ADMIN_MINUTES: '600' })).toThrow();
    expect(() => loadEnv({ ...base, SESSION_ABSOLUTE_ADMIN_HOURS: '48' })).toThrow();
  });

  it('refuses to send email in production without an email server', () => {
    const env = loadEnv({
      ...base,
      NODE_ENV: 'production',
      APP_BASE_URL: 'https://example.com',
      ADMIN_BASE_URL: 'https://admin.example.com',
      TRUST_PROXY: '1',
    });
    expect(() => createEmailTransport(env, createLogger('silent'))).toThrow(/SMTP_HOST/);
  });
});

describe('logging', () => {
  it('hides secrets and personal details', () => {
    const lines: string[] = [];
    const logger = createLogger('info', { write: (line: string) => lines.push(line) });
    logger.info(
      {
        password: 'p@ss-secret',
        user: { email: 'who@example.com', mobile: '9876543210' },
        req: { headers: { cookie: 'nat_session=abc', authorization: 'Bearer xyz' } },
        body: { token: 'reset-token-value' },
        error: { code: 'KEPT' },
      },
      'test',
    );
    const text = lines.join('');
    for (const secret of ['p@ss-secret', 'who@example.com', '9876543210', 'nat_session=abc', 'xyz', 'reset-token-value']) {
      expect(text).not.toContain(secret);
    }
    expect(text).toContain('KEPT');
  });

  it('describes failures without the values behind them', () => {
    const database = Object.assign(new Error('Failed query ... params: who@example.com'), {
      cause: { code: '23505', constraint: 'users_email_key' },
    });
    expect(describeError(database)).toEqual({ type: 'database', errorCode: '23505', constraint: 'users_email_key' });
    const other = describeError(new Error('Could not reach who@example.com on +919876543210'));
    expect(JSON.stringify(other)).not.toMatch(/who@example|9876543210/);
  });
});

describe('the page to open after signing in', () => {
  it.each(['/home', '/account/orders/NAT-ORD-000001?tab=1', '/home/products?collection=wedding#collection'])(
    'accepts %s',
    (path) => expect(safeInternalPath(path)).toBe(path),
  );

  it.each([
    'https://evil.example', '//evil.example', '/\\evil.example', '\\/evil.example', '/..//evil.example',
    '/.//evil.example', '/\t/evil.example', '/\n//evil.example', 'home', '', 'javascript:alert(1)', null, 7,
    ['/home'], `/${'a'.repeat(600)}`,
  ])('refuses %s', (value) => expect(safeInternalPath(value)).toBeNull());
});

describe('input rules', () => {
  it('reads a mobile number with or without +91', () => {
    for (const value of ['9876543210', '+919876543210', '98765 43210', '98765-43210']) {
      expect(mobileSchema.parse(value)).toBe('+919876543210');
    }
    for (const value of ['1234567890', '98765', '+915876543210', '+1234', 'abcdefghij']) {
      expect(mobileSchema.safeParse(value).success).toBe(false);
    }
  });

  it('tidies the email and drops unknown fields', () => {
    const parsed = registerSchema.parse({
      name: ' Asha ',
      email: ' Asha@Example.COM ',
      mobile: '9876543210',
      password: 'long-enough',
      role: 'admin',
      status: 'active',
    });
    expect(parsed).toEqual({ name: 'Asha', email: 'asha@example.com', mobile: '+919876543210', password: 'long-enough' });
  });

  it('does not reveal password rules when checking a password', () => {
    expect(loginSchema.safeParse({ mobile: '9876543210', password: 'x' }).success).toBe(true);
  });

  it('refuses an empty change, and a partial address change keeps other fields absent', () => {
    expect(profileSchema.safeParse({}).success).toBe(false);
    expect(addressUpdateSchema.safeParse({}).success).toBe(false);
    expect(addressUpdateSchema.parse({ isDefault: true })).toEqual({ isDefault: true });
  });
});

describe('sealed values', () => {
  const sealer = createSealer('s'.repeat(32), 'one');

  it('opens only what it sealed, for the same purpose and before it ends', () => {
    const sealed = sealer.seal({ secret: 'value' }, 60);
    expect(sealed).not.toContain('value');
    expect(sealer.open(sealed)).toEqual({ secret: 'value' });
    expect(createSealer('s'.repeat(32), 'two').open(sealed)).toBeNull();
    expect(sealer.open(`${sealed.slice(0, -2)}AA`)).toBeNull();
    expect(sealer.open(sealer.seal({}, -1))).toBeNull();
    expect(sealer.open('junk')).toBeNull();
  });
});

describe('roles', () => {
  it('keeps customer and admin abilities apart', () => {
    expect(can('customer', 'account:manage_own')).toBe(true);
    expect(can('customer', 'admin:access')).toBe(false);
    expect(can('admin', 'admin:access')).toBe(true);
    expect(can('admin', 'account:manage_own')).toBe(false);
  });
});
