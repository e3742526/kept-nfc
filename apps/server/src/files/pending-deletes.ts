import type pg from 'pg';
import { withSystem } from '../db/scope.js';
import type { BlobStore } from '../storage/blob-store.js';
import { lockBlobKeys } from './blob-locks.js';

type DeleteKind = 'purge' | 'import';
const BATCH = 500;

export async function enqueueBlobDeletes(
  client: pg.PoolClient,
  kind: DeleteKind,
  keys: readonly string[],
): Promise<void> {
  if (keys.length > 0) {
    await client.query('SELECT kept.enqueue_blob_deletes($1, $2)', [kind, keys]);
  }
}

export async function drainBlobDeletes(
  pool: pg.Pool,
  kind: DeleteKind,
  blobs: BlobStore,
  log: { error: (data: object, message: string) => void },
): Promise<{ deleted: number; failed: string[] }> {
  const failed: string[] = [];
  let deleted = 0;
  let after = '';
  for (let round = 0; round < 100; round++) {
    const { rows } = await withSystem(pool, (_tx, c) =>
      c.query<{ key: string }>('SELECT kept.list_blob_deletes($1, $2, $3) AS key', [
        kind,
        after,
        BATCH,
      ]),
    );
    for (const { key } of rows) {
      try {
        const removed = await withSystem(pool, async (_tx, c) => {
          await lockBlobKeys(c, [key]);
          const taken = await c.query<{ taken: boolean }>(
            'SELECT kept.take_blob_delete($1, $2) AS taken',
            [kind, key],
          );
          if (!taken.rows[0]?.taken) return false;
          if (kind === 'purge') {
            const { rowCount } = await c.query(
              'SELECT kept.unreferenced_storage_keys($1::text[])',
              [[key]],
            );
            if (!rowCount) return false;
          }
          // Failure rolls back the queue removal. Retrying an already-removed object is safe.
          await blobs.delete(key);
          return true;
        });
        if (removed) deleted += 1;
      } catch (err) {
        failed.push(key);
        log.error({ err, key }, 'a pending blob could not be deleted');
      }
      after = key;
    }
    if (rows.length < BATCH) break;
  }
  return { deleted, failed };
}
