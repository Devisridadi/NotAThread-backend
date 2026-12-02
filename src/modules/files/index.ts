// files module: picture records, signed uploads, content checks and resizing, public addresses.
import type { Router } from 'express';
import type { Audit } from '../../core/audit/audit';
import type { Auth } from '../../core/auth/auth';
import type { Database } from '../../core/db/database';
import { invalid } from '../../core/errors/app-error';
import type { Logger } from '../../core/logger/logger';
import type { FilesPort } from '../../core/ports/files.port';
import type { Limiters } from '../../core/rate-limit/limiters';
import type { Queue } from '../../core/queue/queue';
import type { LocalStorage } from '../../core/storage/local-storage';
import type { Storage } from '../../core/storage/storage';
import { createFilesController, localFileRoutes } from './files.controller';
import { toFileRef } from './files.mapper';
import * as repository from './files.repository';
import { filesRoutes } from './files.routes';
import { createFilesService, type FilesService } from './files.service';

/** How long a signed address of a private picture works. */
const PRIVATE_SECONDS = 900;

export interface FilesDeps {
  database: Database;
  audit: Audit;
  auth: Auth;
  queue: Queue;
  logger: Logger;
  storage: Storage;
  /** Present when files are kept in local folders: the API then serves them itself. */
  localStorage?: LocalStorage;
  /** Where public pictures are served from (no trailing slash needed). */
  publicBaseUrl: string;
  maxBytes: number;
}

export interface FilesModule {
  port: FilesPort;
  service: FilesService;
  routes(limiters: Limiters): Router;
  /** Routes that read the request body as raw bytes: they go before the JSON-only rule. */
  uploadRoutes(): Router[];
  readRoutes(limiters: Limiters): Router[];
}

export function createFilesModule(deps: FilesDeps): FilesModule {
  const { database, publicBaseUrl } = deps;
  const service = createFilesService(deps);
  const controller = createFilesController(deps.auth, service);
  const local = deps.localStorage ? localFileRoutes(deps.localStorage, deps.maxBytes) : null;

  const port: FilesPort = {
    async assertOwnedPrivate(tx, ids, userId, purpose) {
      const unique = [...new Set(ids)];
      const found = await repository.findReadyPrivate(tx.db, unique);
      if (found.filter((row) => row.ownerUserId === userId && row.purpose === purpose).length !== unique.length) {
        throw invalid('A photo is missing or not ready. Upload it again and try once more.', [
          { field: 'attachmentFileIds', issue: 'file_not_available' },
        ]);
      }
    },
    async privateRefs(ids) {
      const rows = await repository.findReadyPrivate(database.db, [...new Set(ids)]);
      const refs = await Promise.all(
        rows.map(async (row) => {
          const url = await deps.storage.signDownload({ bucket: 'private', key: row.objectKey, expiresSeconds: PRIVATE_SECONDS });
          return [row.id, { ...toFileRef(row, publicBaseUrl), url, thumbUrl: undefined, mediumUrl: undefined }] as const;
        }),
      );
      return new Map(refs);
    },
    async discardPrivate(tx, ids) {
      const rows = (await repository.findFiles(tx.db, [...new Set(ids)])).filter((row) => row.bucket === 'private');
      for (const row of rows) {
        const variants = row.variants as { medium?: { key: string }; thumb?: { key: string } };
        for (const key of [row.objectKey, variants.medium?.key, variants.thumb?.key]) {
          if (key) await deps.storage.remove('private', key);
        }
      }
      await repository.deleteFiles(tx.db, rows.map((row) => row.id));
      return rows.length;
    },
    async readPrivate(id) {
      const [row] = await repository.findReadyPrivate(database.db, [id]);
      if (!row) return null;
      const body = await deps.storage.read('private', row.objectKey);
      return body ? { body, mimeType: row.mimeType } : null;
    },
    async refs(ids) {
      const rows = await repository.findReadyPublic(database.db, [...new Set(ids)]);
      return new Map(rows.map((row) => [row.id, toFileRef(row, publicBaseUrl)]));
    },
    async assertPublicImages(tx, ids) {
      const unique = [...new Set(ids)];
      const found = await repository.findReadyPublic(tx.db, unique);
      if (found.length !== unique.length) {
        throw invalid('A photo is missing or not ready. Upload it again and try once more.', [
          { field: 'images', issue: 'file_not_available' },
        ]);
      }
    },
  };

  return {
    port,
    service,
    routes: (limiters) => filesRoutes(controller, deps.auth, limiters),
    uploadRoutes: () => (local ? [local.uploads] : []),
    readRoutes: (limiters) => (local ? [local.reads(limiters.publicReads)] : []),
  };
}
