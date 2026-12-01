import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildServices } from '../src/composition-root';
import { loadEnv } from '../src/core/config/env';
import { ADMIN, createHarness, WEB, type Harness } from './helpers';

let harness: Harness;
beforeAll(async () => {
  harness = await createHarness();
});
beforeEach(() => harness.freshApp());
afterAll(() => harness.close());

const get = (path: string) => request(harness.app).get(`/api/v1${path}`);

describe('health and readiness', () => {
  it('answers health without details', async () => {
    const response = await get('/health');
    expect(response.status).toBe(200);
    expect(response.body.data).toEqual({ status: 'ok' });
    expect(response.body.meta.requestId).toBeTruthy();
  });

  it('is ready when the database and queue answer', async () => {
    const response = await get('/ready');
    expect(response.status).toBe(200);
    expect(response.body.data).toEqual({ status: 'ready' });
  });

  it('is not ready when the queue is not running, and says only which part', async () => {
    const stopped = buildServices(loadEnv(), 'api');
    const response = await request(stopped.app()).get('/api/v1/ready');
    expect(response.status).toBe(503);
    expect(response.body.error.details).toEqual([{ field: 'queue', issue: 'unavailable' }]);
    await stopped.close();
  });
});

describe('request handling', () => {
  it('sets security headers and forbids caching', async () => {
    const response = await get('/health');
    expect(response.headers['content-security-policy']).toContain("default-src 'none'");
    expect(response.headers['content-security-policy']).toContain("frame-ancestors 'none'");
    expect(response.headers['x-content-type-options']).toBe('nosniff');
    expect(response.headers['x-frame-options']).toBe('DENY');
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.headers['x-powered-by']).toBeUndefined();
  });

  it('keeps a well-formed request id and replaces a bad one', async () => {
    expect((await get('/health').set('X-Request-Id', 'abc-123')).headers['x-request-id']).toBe('abc-123');
    expect((await get('/health').set('X-Request-Id', 'a b<c>')).headers['x-request-id']).not.toBe('a b<c>');
  });

  it('answers unknown paths with the error envelope', async () => {
    const response = await get('/nothing');
    expect(response.status).toBe(404);
    expect(response.body.error).toMatchObject({ code: 'NOT_FOUND', requestId: expect.any(String) });
  });

  it('allows only the web and admin origins', async () => {
    for (const origin of [WEB, ADMIN]) {
      const response = await get('/auth/providers').set('Origin', origin);
      expect(response.headers['access-control-allow-origin']).toBe(origin);
      expect(response.headers['access-control-allow-credentials']).toBe('true');
    }
    const other = await get('/auth/providers').set('Origin', 'https://evil.example');
    expect(other.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('answers a preflight from an allowed origin', async () => {
    const response = await request(harness.app).options('/api/v1/auth/login').set('Origin', WEB);
    expect(response.status).toBe(204);
    expect(response.headers['access-control-allow-headers']).toContain('X-CSRF-Token');
  });

  it('refuses a change sent from another site', async () => {
    const response = await request(harness.app)
      .post('/api/v1/auth/login')
      .set('Origin', 'https://evil.example')
      .send({});
    expect(response.status).toBe(403);
    expect(response.body.error.code).toBe('CSRF_INVALID');
  });

  it('accepts JSON only', async () => {
    const form = await request(harness.app)
      .post('/api/v1/auth/login')
      .set('Content-Type', 'application/x-www-form-urlencoded')
      .send('mobile=1');
    expect(form.status).toBe(415);
    const broken = await request(harness.app)
      .post('/api/v1/auth/login')
      .set('Content-Type', 'application/json')
      .send('{"mobile":');
    expect(broken.status).toBe(400);
    expect(broken.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('refuses a body that is too large', async () => {
    const response = await request(harness.app)
      .post('/api/v1/auth/login')
      .send({ mobile: 'x'.repeat(200_000) });
    expect(response.status).toBe(413);
  });

  it('limits each address to 300 requests a minute, but not health checks', async () => {
    const app = harness.app;
    for (let sent = 0; sent < 300; sent += 20) {
      await Promise.all(Array.from({ length: 20 }, () => request(app).get('/api/v1/auth/providers')));
    }
    const refused = await request(app).get('/api/v1/auth/providers');
    expect(refused.status).toBe(429);
    expect(refused.body.error.code).toBe('RATE_LIMITED');
    expect(Number(refused.headers['retry-after'])).toBeGreaterThan(0);
    expect((await request(app).get('/api/v1/health')).status).toBe(200);
    // Session checks have their own limit, so browsing cannot make a signed-in person look signed out.
    expect((await request(app).get('/api/v1/auth/me')).status).toBe(401);
    expect((await request(app).get('/api/v1/auth/admin/me')).status).toBe(401);
  });

  it('limits session checks too, at 6,000 a minute for each address', async () => {
    const app = harness.app;
    for (let sent = 0; sent < 6000; sent += 100) {
      await Promise.all(Array.from({ length: 100 }, () => request(app).get('/api/v1/auth/me')));
    }
    expect((await request(app).get('/api/v1/auth/me')).status).toBe(429);
    expect((await request(app).get('/api/v1/auth/providers')).status).toBe(200);
  }, 60_000);
});
