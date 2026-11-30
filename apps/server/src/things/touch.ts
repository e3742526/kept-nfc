import type pg from 'pg';

/** Advance the thing's version and sync watermark when a related row changed. Call in its write transaction. */
export async function forceTouchThings(client: pg.ClientBase, thingIds: readonly string[]) {
  if (thingIds.length === 0) return;
  await client.query(`SELECT set_config('kept.touch', 'force', true)`);
  await client.query('UPDATE public.things SET updated_at = now() WHERE id = ANY ($1::uuid[])', [
    thingIds,
  ]);
  await client.query(`SELECT set_config('kept.touch', '', true)`);
}
