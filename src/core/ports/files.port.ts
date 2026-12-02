import type { FileRef } from '@nat/contracts/entities';
import type { Tx } from '../db/database';

export interface FilesPort {
  /** Public pictures that are ready, by id. Files that are unknown, not ready or private are left out. */
  refs(ids: string[]): Promise<Map<string, FileRef>>;
  /** Refuses (400) unless every file is a ready, public product or collection picture. */
  assertPublicImages(tx: Tx, ids: string[]): Promise<void>;
  /** Refuses (400) unless every file is a ready, private picture of this purpose that this customer sent. */
  assertOwnedPrivate(tx: Tx, ids: string[], userId: string, purpose: 'request' | 'review'): Promise<void>;
  /**
   * Short-lived addresses of private pictures, by id. The caller must already have checked that the
   * reader may see them.
   */
  privateRefs(ids: string[]): Promise<Map<string, FileRef>>;
  /** The bytes of a ready private picture, or null. The caller decides who may see it. */
  readPrivate(id: string): Promise<{ body: Buffer; mimeType: string } | null>;
}
