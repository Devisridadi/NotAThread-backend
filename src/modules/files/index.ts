// files module: picture records and their public addresses. Uploads are added in the next task.
import type { Database } from '../../core/db/database';
import { invalid } from '../../core/errors/app-error';
import type { FilesPort } from '../../core/ports/files.port';
import { toFileRef } from './files.mapper';
import * as repository from './files.repository';

export interface FilesDeps {
  database: Database;
  /** Where public pictures are served from (no trailing slash needed). */
  publicBaseUrl: string;
}

export function createFilesModule({ database, publicBaseUrl }: FilesDeps): { port: FilesPort } {
  const port: FilesPort = {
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
  return { port };
}
