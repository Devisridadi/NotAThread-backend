import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve, sep } from 'node:path';
import type { Sealer } from '../crypto/crypto';
import { assertSafeKey, type Bucket, type SignedUpload, type Storage } from './storage';

export const LOCAL_UPLOAD_PATH = '/api/v1/files/local-upload';
export const LOCAL_DOWNLOAD_PATH = '/api/v1/files/local-download';

interface UploadGrant {
  bucket: Bucket;
  key: string;
  contentType: string;
  sizeBytes: number;
}
interface DownloadGrant {
  bucket: Bucket;
  key: string;
}

export interface LocalStorage extends Storage {
  /** Takes a file sent to a signed address. Returns false when the address is not valid. */
  acceptUpload(token: string, contentType: string, body: Buffer): Promise<'ok' | 'invalid' | 'mismatch'>;
  /** The file behind a signed download address, or null. */
  openDownload(token: string): Promise<{ body: Buffer; key: string } | null>;
  /** Public files only, by key (for the API's public assets route). */
  readPublic(key: string): Promise<Buffer | null>;
}

/** Folders on this computer, with signed addresses on this API: the same promises as the S3 adapter. */
export function createLocalStorage(directory: string, sealer: Sealer): LocalStorage {
  const root = resolve(directory);
  const pathOf = (bucket: Bucket, key: string) => {
    assertSafeKey(key);
    const full = resolve(join(root, bucket, key));
    if (!full.startsWith(join(root, bucket) + sep)) throw new Error('Unsafe file key.');
    return full;
  };

  const storage: LocalStorage = {
    async signUpload({ bucket, key, contentType, sizeBytes, expiresSeconds }) {
      assertSafeKey(key);
      const token = sealer.seal({ bucket, key, contentType, sizeBytes } satisfies UploadGrant, expiresSeconds);
      const signed: SignedUpload = {
        url: `${LOCAL_UPLOAD_PATH}/${token}`,
        method: 'PUT',
        headers: { 'Content-Type': contentType },
        expiresAt: new Date(Date.now() + expiresSeconds * 1000).toISOString(),
      };
      return signed;
    },
    async signDownload({ bucket, key, expiresSeconds }) {
      assertSafeKey(key);
      return `${LOCAL_DOWNLOAD_PATH}/${sealer.seal({ bucket, key } satisfies DownloadGrant, expiresSeconds)}`;
    },
    async read(bucket, key) {
      try {
        return await readFile(pathOf(bucket, key));
      } catch (error) {
        if ((error as { code?: string }).code === 'ENOENT') return null;
        throw error;
      }
    },
    async write(bucket, key, body) {
      const path = pathOf(bucket, key);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, body);
    },
    async remove(bucket, key) {
      await rm(pathOf(bucket, key), { force: true });
    },
    async list(bucket, prefix) {
      const base = join(root, bucket);
      try {
        const entries = await readdir(base, { recursive: true, withFileTypes: true });
        return entries
          .filter((entry) => entry.isFile())
          .map((entry) => relative(base, join(entry.parentPath, entry.name)).split(sep).join('/'))
          .filter((key) => key.startsWith(prefix))
          .sort();
      } catch (error) {
        if ((error as { code?: string }).code === 'ENOENT') return [];
        throw error;
      }
    },
    async acceptUpload(token, contentType, body) {
      const grant = sealer.open<UploadGrant>(token);
      if (!grant) return 'invalid';
      // The same promises the signed S3 address makes: the declared type and the exact size.
      if (contentType !== grant.contentType || body.length !== grant.sizeBytes) return 'mismatch';
      await storage.write(grant.bucket, grant.key, body, grant.contentType);
      return 'ok';
    },
    async openDownload(token) {
      const grant = sealer.open<DownloadGrant>(token);
      if (!grant) return null;
      const body = await storage.read(grant.bucket, grant.key);
      return body ? { body, key: grant.key } : null;
    },
    readPublic: (key) => storage.read('public', key),
  };
  return storage;
}
