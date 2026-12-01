import type { FileRef } from '@nat/contracts/entities';
import type { Tx } from '../db/database';

export interface FilesPort {
  /** Public pictures that are ready, by id. Files that are unknown, not ready or private are left out. */
  refs(ids: string[]): Promise<Map<string, FileRef>>;
  /** Refuses (400) unless every file is a ready, public product or collection picture. */
  assertPublicImages(tx: Tx, ids: string[]): Promise<void>;
}
