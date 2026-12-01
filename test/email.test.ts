/** The email worker: transactions, retries, the delivery log and giving up. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { EmailTransport } from '../src/core/email/transport';
import { EMAIL_RETRY_DELAYS_SECONDS } from '../src/core/queue/jobs';
import { Browser, createHarness, customer, type Harness } from './helpers';

let failing = true;
const sent: string[] = [];
const transport: EmailTransport = {
  async send(message) {
    if (failing) throw new Error(`550 mailbox ${message.to} unavailable`);
    sent.push(message.to);
  },
};

let harness: Harness;
beforeAll(async () => {
  harness = await createHarness({ emailTransport: transport, pollingIntervalSeconds: 0.5 });
  await harness.services.startJobs();
});
beforeEach(async () => {
  await harness.reset();
  failing = true;
  sent.length = 0;
});
afterAll(() => harness.close());

interface Delivery {
  status: string;
  attempts: number;
  last_error: string | null;
}
const delivery = async () =>
  (await harness.sql<Delivery>('SELECT status, attempts, last_error FROM email_deliveries'))[0]!;
const waiting = () =>
  harness.sql<{ wait: number }>(
    `SELECT round(extract(epoch FROM start_after - now()))::int AS wait FROM pgboss.job
     WHERE name = 'email.send' AND state = 'created'`,
  );
/** Brings the next try forward instead of waiting for it. */
const hurry = () => harness.sql("UPDATE pgboss.job SET start_after = now() WHERE state = 'created'");

async function requestReset() {
  const { details } = await customer(harness);
  await new Browser(harness).post('/auth/password/forgot', { email: details.email });
  return details;
}

describe('email delivery', () => {
  it('tries again after 30 s, 2 min, 10 min, 1 h and 6 h, then marks the email failed', async () => {
    await requestReset();
    for (const [index, delay] of EMAIL_RETRY_DELAYS_SECONDS.entries()) {
      await expect.poll(async () => (await delivery()).attempts, { timeout: 15_000 }).toBe(index + 1);
      expect((await delivery()).status).toBe('queued');
      const [next] = await waiting();
      expect(Math.abs(next!.wait - delay)).toBeLessThanOrEqual(5);
      // The reset link would end before the last waits; keep it alive for this test of the schedule.
      await hurry();
    }
    await expect.poll(async () => (await delivery()).status, { timeout: 15_000 }).toBe('failed');
    const final = await delivery();
    expect(final.attempts).toBe(EMAIL_RETRY_DELAYS_SECONDS.length + 1);
    expect(final.last_error).toContain('550');
    expect(final.last_error).not.toContain('@example.com');
    expect(await waiting()).toHaveLength(0);
  }, 90_000);

  it('records success after a retry', async () => {
    const details = await requestReset();
    await expect.poll(async () => (await delivery()).attempts, { timeout: 15_000 }).toBe(1);
    failing = false;
    await hurry();
    await expect.poll(async () => (await delivery()).status, { timeout: 15_000 }).toBe('sent');
    expect(await delivery()).toEqual({ status: 'sent', attempts: 2, last_error: null });
    expect(sent).toEqual([details.email]);
  });

  it('queues the email in the same transaction as the change', async () => {
    await customer(harness);
    const { database, queue } = harness.services;
    await expect(
      database.withTx(async (tx) => {
        await queue.send('email.send', { deliveryId: 'x', sealed: 'y' }, { tx, startAfterSeconds: 60 });
        throw new Error('undo');
      }),
    ).rejects.toThrow('undo');
    expect(await waiting()).toHaveLength(0);
  });
});
