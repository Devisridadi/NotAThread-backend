/** Where files are kept. One behaviour, two adapters: local folders for development, S3 (Cloudflare R2) for hosting. */
export type Bucket = 'public' | 'private';

export interface SignedUpload {
  url: string;
  method: 'PUT';
  /** The browser must send exactly these headers. */
  headers: Record<string, string>;
  expiresAt: string;
}

export interface Storage {
  /** A short-lived address the browser may send one file to. The type and size are part of the signature. */
  signUpload(input: { bucket: Bucket; key: string; contentType: string; sizeBytes: number; expiresSeconds: number }): Promise<SignedUpload>;
  /** A short-lived address to read a private file. */
  signDownload(input: { bucket: Bucket; key: string; expiresSeconds: number }): Promise<string>;
  /** The file's bytes, or null when it is not there. */
  read(bucket: Bucket, key: string): Promise<Buffer | null>;
  write(bucket: Bucket, key: string, body: Buffer, contentType: string): Promise<void>;
  /** Removing a file that is not there is not an error. */
  remove(bucket: Bucket, key: string): Promise<void>;
  /** Every key that starts with the prefix (empty for all). Used by backups. */
  list(bucket: Bucket, prefix: string): Promise<string[]>;
}

/** Keys are made by this server; anything else is refused before it reaches a disk or a bucket. */
export const SAFE_KEY = /^[a-z0-9][a-z0-9_-]*(\/[a-z0-9][a-z0-9_.-]*)+$/;

export function assertSafeKey(key: string): void {
  if (key.length > 200 || !SAFE_KEY.test(key) || key.includes('..')) throw new Error('Unsafe file key.');
}
