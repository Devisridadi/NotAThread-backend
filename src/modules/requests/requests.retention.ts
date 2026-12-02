/** The privacy policy's promise: reference photos of a closed request are removed after two years. */
import * as repository from './requests.repository';
import type { RequestsDeps } from './requests.context';

export async function purgeOldPhotos({ database, audit, files }: RequestsDeps, before: Date): Promise<number> {
  let removed = 0;
  for (const id of await repository.oldRequestIdsWithPhotos(database.db, before)) {
    await database.withTx(async (tx) => {
      const ids = await repository.detachPhotos(tx.db, id);
      removed += await files.discardPrivate(tx, ids);
      await repository.insertEvent(tx.db, { requestId: id, actorRole: 'system', title: 'Photos removed', detail: 'Reference photos are kept for two years.' });
      await audit.record(tx, { actorUserId: null, actorRole: 'system', action: 'request.photos_removed', entityType: 'request', entityId: id, after: { photos: ids.length } });
    });
  }
  return removed;
}
