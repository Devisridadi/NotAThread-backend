/**
 * Every route the API has, called by a visitor and by a customer (PRD 15, blueprint 5.1). A new route is
 * private unless it is named here, so one that forgets its guard fails this test.
 */
import { API_PREFIX } from '../src/contracts/auth';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Browser, createHarness, customer, type Harness } from './helpers';

let harness: Harness;
beforeAll(async () => {
  harness = await createHarness({}, { LOG_LEVEL: 'silent' });
  await harness.reset();
});
afterAll(() => harness.close());

type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';
interface Found {
  method: Method;
  path: string;
}
interface Layer {
  route?: { path: string | string[]; methods: Record<string, boolean> };
  handle?: { stack?: Layer[] };
}

function walk(stack: Layer[], found: Found[] = []): Found[] {
  for (const layer of stack) {
    if (layer.route) {
      for (const path of [layer.route.path].flat()) {
        for (const method of Object.keys(layer.route.methods)) found.push({ method: method as Method, path });
      }
    } else if (layer.handle?.stack) walk(layer.handle.stack, found);
  }
  return found;
}

const routes = () => walk((harness.app as unknown as { router: { stack: Layer[] } }).router.stack);
const isAdmin = (path: string) => path.startsWith('/admin/') || path === '/auth/admin/me';
const concrete = (path: string) => path.replace(/:[A-Za-z]+/g, '00000000-0000-7000-8000-000000000000').replace(/\*[A-Za-z]+/g, 'x');
const call = (browser: Browser, { method, path }: Found) =>
  method === 'get' ? browser.get(concrete(path)) : browser.send(method, concrete(path), {});

/** What a visitor may reach without signing in. */
const PUBLIC = new Set(
  `
GET /health
GET /ready
PUT /files/local-upload/:token
GET /auth/csrf
GET /auth/providers
POST /auth/register
POST /auth/login
POST /auth/logout
POST /auth/password/forgot
POST /auth/password/reset
GET /auth/google/start
GET /auth/google/callback
POST /auth/google/link
GET /auth/admin/csrf
POST /auth/admin/login
POST /auth/admin/logout
GET /files/local-download/:token
GET /assets/*key
GET /collections
GET /collections/:slug
GET /products
GET /products/:slug
GET /offers
GET /service-areas/check
GET /products/:slug/reviews
GET /reviews/featured
GET /reviews/:id/photos/:fileId
GET /content/landing
GET /content/home
GET /site-settings
POST /contact
`.trim().split('\n').map((line) => line.trim()),
);

describe('who may call what', () => {
  it('refuses a visitor everywhere except the named public routes', async () => {
    const open: string[] = [];
    for (const route of routes()) {
      const response = await call(new Browser(harness, route.path.includes('/admin') ? 'admin' : 'customer'), route);
      if (response.status !== 401) open.push(`${route.method.toUpperCase()} ${route.path}`);
    }
    expect(open.filter((name) => !PUBLIC.has(name))).toEqual([]);
    expect(open.filter((name) => isAdmin(name.split(' ')[1]!))).toEqual([]);
  });

  it('refuses a signed-in customer on every admin route', async () => {
    harness.freshApp();
    const { browser } = await customer(harness);
    const admin = routes().filter((route) => isAdmin(route.path));
    expect(admin.length).toBeGreaterThan(60);
    const reached: string[] = [];
    for (const [index, route] of admin.entries()) {
      // A new address now and then, so the general request limit is not what refuses.
      if (index % 50 === 0) browser.address = `10.200.${index}.1`;
      const response = await browser.raw(route.method, concrete(route.path)).set('Origin', 'http://localhost:3002').set('X-CSRF-Token', browser.cookie('nat_csrf')!);
      if (![401, 403].includes(response.status)) reached.push(`${route.method.toUpperCase()} ${route.path} ${response.status} ${API_PREFIX}`);
    }
    expect(reached).toEqual([]);
  });
});
