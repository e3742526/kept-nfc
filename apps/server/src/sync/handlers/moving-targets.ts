import { findMove, requireMovingOn } from '../../moving/service.js';
import { type Dropped, goneDrop, type OpCtx, presenceOf, requireLive } from './common.js';

const missing: Dropped = { outcome: 'dropped', reason: 'target_missing' };

/** Check a moving box in the source and an optional room in the move's destination. */
export async function checkMovingTargets(
  ctx: OpCtx,
  locationId: string,
  { moveId, containerId, placeId }: { moveId: string; containerId: string; placeId?: string },
): Promise<Dropped | null> {
  const { client } = ctx;
  await requireMovingOn(ctx, locationId);
  const move = await findMove(client, moveId);
  const source = locationId.toLowerCase();
  if (move?.location_id !== source) return missing;

  const destination = move.to_location_id ?? source;
  const box = await presenceOf(client, 'thing', containerId);
  if (box.locationId !== source && !(box.state === 'live' && box.locationId === destination)) {
    return missing;
  }
  if (box.state !== 'live') return goneDrop('thing', containerId, box);
  if (!placeId) return null;

  if (destination !== source) {
    const { rows } = await client.query<{ writable: boolean }>(
      'SELECT $1::uuid IN (SELECT kept.writable_location_ids()) AS writable',
      [destination],
    );
    if (!rows[0]?.writable) return missing;
  }
  const gone = await requireLive(client, [{ type: 'place', id: placeId }], destination);
  if (!gone) return null;
  if (gone.subject) {
    if (destination === source) return gone;
    // The result is private to the writer. The source inbox keeps only the submitted room ID
    // for Restore, which checks the restoring user's access to the room.
    return {
      outcome: 'dropped',
      reason: gone.reason,
      ...(gone.notice ? { notice: gone.notice } : {}),
      subject: { ...gone.subject, name: '' },
    };
  }

  const { rowCount } = await client.query(
    'SELECT 1 FROM public.places WHERE id = $1 AND location_id <> $2 AND deleted_at IS NULL',
    [placeId, destination],
  );
  return rowCount ? { outcome: 'dropped', reason: 'invalid' } : missing;
}
