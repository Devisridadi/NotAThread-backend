/** Signed uploads, confirmation, content checks, resizing and cleanup. */
import { randomUUID } from 'node:crypto';
import { PRIVATE_PURPOSES, PUBLIC_PURPOSES, type FileStatus, type PresignInput, type PresignResponse, type PrivateFileUrl } from '@nat/contracts/files';
import type { Audit } from '../../core/audit/audit';
import type { Database } from '../../core/db/database';
import { forbidden, invalid, notFound } from '../../core/errors/app-error';
import type { Logger } from '../../core/logger/logger';
import { QUEUES } from '../../core/queue/jobs';
import type { Queue } from '../../core/queue/queue';
import type { Bucket, Storage } from '../../core/storage/storage';
import { toFileRef } from './files.mapper';
import { encodeImage, FORMAT_MIME } from '../../core/images/encode-image';
import * as repository from './files.repository';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SIGNED_SECONDS = 600;
const DOWNLOAD_SECONDS = 300;
const ABANDONED_AFTER_MS = 24 * 60 * 60 * 1000;
const FOLDERS = { product: 'products', collection: 'collections', content: 'content', request: 'requests', review: 'reviews' } as const;
/** What sharp reports for each allowed type. */
const FORMATS = FORMAT_MIME;

export type Who = { userId: string; role: 'customer' | 'admin' };

export interface FilesServiceDeps {
  database: Database;
  audit: Audit;
  queue: Queue;
  storage: Storage;
  logger: Logger;
  publicBaseUrl: string;
  maxBytes: number;
}

export type FilesService = ReturnType<typeof createFilesService>;

export function createFilesService({ database, audit, queue, storage, logger, publicBaseUrl, maxBytes }: FilesServiceDeps) {
  const bucketOf = (purpose: string): Bucket => ((PUBLIC_PURPOSES as readonly string[]).includes(purpose) ? 'public' : 'private');

  /** Customers may send only what stays private; the shop's own pictures come from the admin. */
  function allowed(who: Who, purpose: string): boolean {
    const list: readonly string[] = who.role === 'admin' ? PUBLIC_PURPOSES : PRIVATE_PURPOSES;
    return list.includes(purpose);
  }

  async function own(id: string, who: Who) {
    const row = UUID.test(id) ? await repository.findFile(database.db, id) : null;
    // Someone else's file answers "not found". The admin may look at any file.
    if (!row || (who.role !== 'admin' && row.ownerUserId !== who.userId)) throw notFound('That file was not found.');
    return row;
  }

  const status = (row: repository.FileRow): FileStatus => {
    const ref = row.status === 'ready' && row.bucket === 'public' ? toFileRef(row, publicBaseUrl) : null;
    return {
      id: row.id,
      status: row.status,
      url: ref?.url ?? null,
      thumbUrl: ref?.thumbUrl ?? null,
      width: row.status === 'ready' ? row.width : null,
      height: row.status === 'ready' ? row.height : null,
    };
  };

  async function reject(row: repository.FileRow, why: string): Promise<void> {
    logger.info({ fileId: row.id, purpose: row.purpose, reason: why }, 'an upload was refused');
    await storage.remove(row.bucket as Bucket, row.objectKey);
    await repository.updateFile(database.db, row.id, { status: 'rejected' });
  }

  return {
    async presign(input: PresignInput, who: Who): Promise<PresignResponse> {
      if (!allowed(who, input.purpose)) throw forbidden('You cannot upload that kind of picture.');
      if (input.sizeBytes > maxBytes) throw invalid('Each picture can be at most 5 MB.', [{ field: 'sizeBytes', issue: 'too_large' }]);
      const bucket = bucketOf(input.purpose);
      const key = `incoming/${randomUUID()}`;
      const row = await repository.insertFile(database.db, {
        ownerUserId: who.userId,
        purpose: input.purpose,
        bucket,
        objectKey: key,
        mimeType: input.mimeType,
        sizeBytes: input.sizeBytes,
        alt: input.alt,
      });
      const signed = await storage.signUpload({ bucket, key, contentType: input.mimeType, sizeBytes: input.sizeBytes, expiresSeconds: SIGNED_SECONDS });
      return { fileId: row.id, uploadUrl: signed.url, method: signed.method, headers: signed.headers, expiresAt: signed.expiresAt };
    },

    /** The browser says the file arrived. Checking and resizing happen in the worker. */
    async confirm(id: string, who: Who): Promise<FileStatus> {
      const row = await own(id, who);
      if (row.status === 'pending') await queue.send(QUEUES.fileProcess, { fileId: row.id });
      return status(row);
    },

    async status(id: string, who: Who): Promise<FileStatus> {
      return status(await own(id, who));
    },

    /** A short-lived address for a private file. Only its owner or the admin may ask. */
    async privateUrl(id: string, who: Who): Promise<PrivateFileUrl> {
      const row = await own(id, who);
      if (row.status !== 'ready') throw notFound('That file is not ready.');
      if (row.bucket === 'public') return { url: toFileRef(row, publicBaseUrl).url, expiresAt: new Date(Date.now() + DOWNLOAD_SECONDS * 1000).toISOString() };
      const url = await storage.signDownload({ bucket: 'private', key: row.objectKey, expiresSeconds: DOWNLOAD_SECONDS });
      return { url, expiresAt: new Date(Date.now() + DOWNLOAD_SECONDS * 1000).toISOString() };
    },

    /**
     * The worker's job. The type is decided by the file's bytes, not by what was declared. The picture is
     * re-encoded, which drops photo metadata (place, camera, time), and resized copies are made.
     */
    async process(fileId: string): Promise<void> {
      const row = await repository.findFile(database.db, fileId);
      if (!row || row.status !== 'pending') return;
      const original = await storage.read(row.bucket as Bucket, row.objectKey);
      if (!original) return reject(row, 'nothing arrived');
      if (original.length > maxBytes) return reject(row, 'too large');
      if (original.length !== row.sizeBytes) return reject(row, 'size differs from the request');

      const encoded = await encodeImage(original);
      if (!encoded.ok) return reject(row, encoded.reason);
      if (FORMATS[encoded.format] !== row.mimeType) return reject(row, 'type differs from the request');
      const { main, medium, thumb } = encoded;

      const folder = FOLDERS[row.purpose];
      const keys = { main: `${folder}/${row.id}.webp`, medium: `${folder}/${row.id}-800.webp`, thumb: `${folder}/${row.id}-320.webp` };
      const bucket = row.bucket as Bucket;
      await Promise.all([
        storage.write(bucket, keys.main, main, 'image/webp'),
        storage.write(bucket, keys.medium, medium, 'image/webp'),
        storage.write(bucket, keys.thumb, thumb, 'image/webp'),
      ]);
      await database.withTx(async (tx) => {
        await repository.updateFile(tx.db, row.id, {
          status: 'ready',
          objectKey: keys.main,
          mimeType: 'image/webp',
          sizeBytes: main.length,
          width: encoded.width,
          height: encoded.height,
          variants: { medium: { key: keys.medium }, thumb: { key: keys.thumb }, transparent: encoded.transparent },
        });
        await audit.record(tx, {
          actorUserId: row.ownerUserId,
          actorRole: 'system',
          action: 'file.ready',
          entityType: 'file',
          entityId: row.id,
          after: { purpose: row.purpose, bucket: row.bucket },
        });
      });
      await storage.remove(bucket, row.objectKey);
    },

    /** Removes uploads that were never confirmed or were refused, a day after they were started. */
    async cleanup(now = new Date()): Promise<number> {
      const old = await repository.findAbandoned(database.db, new Date(now.getTime() - ABANDONED_AFTER_MS));
      for (const row of old) await storage.remove(row.bucket as Bucket, row.objectKey);
      await repository.deleteFiles(database.db, old.map((row) => row.id));
      if (old.length > 0) logger.info({ removed: old.length }, 'abandoned uploads removed');
      return old.length;
    },
  };
}
