import { CSRF_COOKIES, CSRF_HEADER, type SessionScope } from '@nat/contracts/auth';
import type { Express } from 'express';
import pg from 'pg';
import request from 'supertest';
import { buildServices, type Overrides, type Services } from '../src/composition-root';
import { loadEnv, type Env } from '../src/core/config/env';
import type { EmailMessage, EmailTransport } from '../src/core/email/transport';
import type { GoogleClient, GoogleProfile } from '../src/modules/identity/identity.types';

export const WEB = 'http://localhost:3000';
export const ADMIN = 'http://localhost:3002';

export interface Harness {
  env: Env;
  services: Services;
  app: Express;
  /** Emails the worker has sent. */
  outbox: EmailMessage[];
  /** Queries as the database owner, for set-up and checks. */
  sql<T = Record<string, unknown>>(text: string, values?: unknown[]): Promise<T[]>;
  /** Empties every table. */
  reset(): Promise<void>;
  /** A new application with empty rate-limit counters. */
  freshApp(): void;
  close(): Promise<void>;
}

export async function createHarness(overrides: Overrides = {}, settings: Record<string, string> = {}): Promise<Harness> {
  const env = loadEnv({ ...process.env, ...settings });
  const outbox: EmailMessage[] = [];
  const transport: EmailTransport = {
    async send(message) {
      outbox.push(message);
    },
  };
  const services = buildServices(env, 'api', { emailTransport: transport, ...overrides });
  await services.queue.start();
  const owner = new pg.Client({ connectionString: env.DATABASE_MIGRATION_URL });
  await owner.connect();

  const harness: Harness = {
    env,
    services,
    app: services.app(),
    outbox,
    async sql<T>(text: string, values?: unknown[]) {
      return (await owner.query(text, values)).rows as T[];
    },
    async reset() {
      const tables = await owner.query("SELECT tablename FROM pg_tables WHERE schemaname = 'public'");
      const list = tables.rows.map((row: { tablename: string }) => `public.${row.tablename}`).join(', ');
      await owner.query(`TRUNCATE ${list} RESTART IDENTITY CASCADE`);
      await owner.query('DELETE FROM pgboss.job');
      await owner.query('ALTER SEQUENCE order_ref_seq RESTART; ALTER SEQUENCE custom_ref_seq RESTART');
      outbox.length = 0;
      harness.app = services.app();
    },
    freshApp() {
      harness.app = services.app();
    },
    async close() {
      await owner.end();
      await services.close();
    },
  };
  return harness;
}

type Method = 'get' | 'post' | 'put' | 'patch' | 'delete' | 'options';

interface Cookie {
  value: string;
  path: string;
  attributes: string;
}

/** A browser stand-in: keeps cookies and, for changes, sends the CSRF token and the page's origin. */
export class Browser {
  readonly cookies = new Map<string, Cookie>();
  private static count = 0;
  /** Each browser has its own address, so limits counted by address do not mix. */
  address: string;

  constructor(
    private readonly harness: Harness,
    readonly scope: SessionScope = 'customer',
    address?: string,
  ) {
    Browser.count += 1;
    this.address = address ?? `10.${Math.floor(Browser.count / 250) % 250}.${Browser.count % 250}.1`;
  }

  private keep(headers: string[]) {
    for (const header of headers) {
      const [pair, ...attributes] = header.split('; ');
      const at = pair!.indexOf('=');
      const name = pair!.slice(0, at);
      const value = pair!.slice(at + 1);
      const expires = attributes.find((item) => item.toLowerCase().startsWith('expires='));
      const gone = value === '' || (expires && Date.parse(expires.slice(8)) <= Date.now());
      if (gone) this.cookies.delete(name);
      else {
        const path = attributes.find((item) => item.startsWith('Path='))?.slice(5) ?? '/';
        this.cookies.set(name, { value, path, attributes: attributes.join('; ') });
      }
    }
  }

  cookie(name: string): string | undefined {
    return this.cookies.get(name)?.value;
  }

  setCookie(name: string, value: string, path = '/') {
    this.cookies.set(name, { value, path, attributes: '' });
  }

  /** A request with this browser's cookies; no CSRF token is added. */
  raw(method: Method, path: string) {
    const url = `/api/v1${path}`;
    const test = request(this.harness.app)[method](url).set('X-Forwarded-For', this.address);
    const header = [...this.cookies]
      .filter(([, cookie]) => url.startsWith(cookie.path))
      .map(([name, cookie]) => `${name}=${cookie.value}`)
      .join('; ');
    if (header) test.set('Cookie', header);
    return test;
  }

  private async finish(test: request.Test) {
    const response = await test;
    this.keep([response.headers['set-cookie'] ?? []].flat() as string[]);
    return response;
  }

  async get(path: string) {
    return this.finish(this.raw('get', path));
  }

  /** Asks for a CSRF token, as the web page does before its first change. */
  async csrf(): Promise<string> {
    const response = await this.get(this.scope === 'admin' ? '/auth/admin/csrf' : '/auth/csrf');
    return response.body.data.csrfToken as string;
  }

  async send(method: 'post' | 'put' | 'patch' | 'delete', path: string, body?: object) {
    const token = this.cookie(CSRF_COOKIES[this.scope]) ?? (await this.csrf());
    const test = this.raw(method, path)
      .set(CSRF_HEADER, token)
      .set('Origin', this.scope === 'admin' ? ADMIN : WEB);
    return this.finish(body === undefined ? test : test.send(body));
  }

  post = (path: string, body?: object) => this.send('post', path, body);
  put = (path: string, body?: object) => this.send('put', path, body);
  patch = (path: string, body?: object) => this.send('patch', path, body);
  delete = (path: string) => this.send('delete', path);

  /** A new token for the session the browser holds now. */
  async refreshCsrf() {
    this.cookies.delete(CSRF_COOKIES[this.scope]);
    await this.csrf();
  }
}

let people = 0;

export function person(overrides: Partial<{ name: string; email: string; mobile: string; password: string }> = {}) {
  people += 1;
  const digits = String(people).padStart(5, '0');
  return {
    name: `Test Person ${people}`,
    email: `person${people}@example.com`,
    mobile: `98765${digits}`,
    password: 'correct-horse-battery',
    ...overrides,
  };
}

/** A signed-in customer. */
export async function customer(harness: Harness, details = person()) {
  const browser = new Browser(harness);
  const response = await browser.post('/auth/register', details);
  if (response.status !== 201) throw new Error(`Registration failed: ${JSON.stringify(response.body)}`);
  return { browser, details, user: response.body.data as { id: string; email: string; mobileE164: string } };
}

export const ADMIN_ACCOUNT = { name: 'Shop Owner', email: 'owner@example.com', password: 'a-long-admin-password' };

/** The admin account, made the only way there is. */
export async function admin(harness: Harness, account = ADMIN_ACCOUNT) {
  const { id } = await harness.services.identity.createAdmin(account);
  const browser = new Browser(harness, 'admin');
  const response = await browser.post('/auth/admin/login', { email: account.email, password: account.password });
  if (response.status !== 200) throw new Error(`Admin sign-in failed: ${JSON.stringify(response.body)}`);
  return { browser, id, account };
}

export function fakeGoogle(profile: Partial<GoogleProfile> = {}) {
  const client = {
    profile: {
      sub: 'google-sub-1',
      email: 'gita@example.com',
      emailVerified: true,
      name: 'Gita Google',
      ...profile,
    } as GoogleProfile,
    fail: false,
    calls: [] as { code: string; codeVerifier: string }[],
    authorizationUrl: ({ state, codeChallenge }: { state: string; codeChallenge: string }) =>
      `https://accounts.google.test/auth?state=${state}&code_challenge=${codeChallenge}`,
    async exchange(code: string, codeVerifier: string) {
      client.calls.push({ code, codeVerifier });
      if (client.fail) throw new Error('refused');
      return client.profile;
    },
  };
  return client satisfies GoogleClient;
}

/** A picture the shop may show: a ready, public file record (the upload itself is tested elsewhere). */
export async function publicFile(harness: Harness, name = 'rug') {
  const [row] = await harness.sql<{ id: string }>(
    `INSERT INTO file_assets (purpose, bucket, object_key, mime_type, size_bytes, status, width, height)
     VALUES ('product', 'public', $1, 'image/webp', 1000, 'ready', 800, 600) RETURNING id`,
    [`products/${name}-${Math.random().toString(36).slice(2)}.webp`],
  );
  return row!.id;
}
