import { createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync, randomBytes, timingSafeEqual } from 'node:crypto';

/** A random value safe to put in a link or cookie. */
export const randomToken = (bytes = 32) => randomBytes(bytes).toString('base64url');

export const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

export const sha256Base64Url = (value: string) => createHash('sha256').update(value).digest('base64url');

export const hmac = (secret: string, value: string) => createHmac('sha256', secret).update(value).digest('base64url');

/** Compares without revealing where two values differ. */
export function safeEqual(a: string, b: string): boolean {
  return timingSafeEqual(createHash('sha256').update(a).digest(), createHash('sha256').update(b).digest());
}

export interface Sealer {
  /** Encrypts and signs a value that expires. */
  seal(value: object, ttlSeconds: number): string;
  /** The value, or null when it is altered, expired or sealed for another purpose. */
  open<T>(sealed: string | undefined): T | null;
}

/** AES-256-GCM with a key made from the server secret, separate for each purpose. */
export function createSealer(secret: string, purpose: string): Sealer {
  const key = Buffer.from(hkdfSync('sha256', secret, 'not-a-thread', purpose, 32));
  return {
    seal(value, ttlSeconds) {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      const body = JSON.stringify({ value, until: Date.now() + ttlSeconds * 1000 });
      const data = Buffer.concat([cipher.update(body, 'utf8'), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64url');
    },
    open<T>(sealed: string | undefined): T | null {
      if (!sealed) return null;
      try {
        const raw = Buffer.from(sealed, 'base64url');
        const decipher = createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12), { authTagLength: 16 });
        decipher.setAuthTag(raw.subarray(12, 28));
        const body = Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8');
        const { value, until } = JSON.parse(body) as { value: T; until: number };
        return Date.now() < until ? value : null;
      } catch {
        return null;
      }
    },
  };
}
