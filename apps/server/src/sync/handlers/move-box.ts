import { findMove, requireMovingOn, unpackBox, updateBox } from '../../moving/service.js';
import { goneDrop, type Handler, presenceOf, requireLive } from './common.js';

// `move_box` (1.x, D251) → moving/service.ts: a moving box marked on the phone in the middle of
// the move, where there may be no signal. `packed` and `in_transit` change its state; `unpacked`
// moves the box with everything in it into its room (the op's `placeId`, else the room chosen
// for it) and marks it unpacked, as the Unpack button does.
//
// Ordering (D112, D35): the op's `takenAt` is when it happened on the phone. A state change older
// than the box's last one (another phone said something newer, and synced first) changes nothing
// and is answered `applied`: the newer word stands, and the board shows it. A box whose container
// or room was trashed meanwhile drops with who trashed it, and a restore; a move that was deleted
// drops as `target_missing`; one marked done, or Moving mode turned off there, as `invalid`.

export const moveBoxOp: Handler<'move_box'> = async (ctx, { locationId, takenAt, payload }) => {
  const { client } = ctx;
  await requireMovingOn(ctx, locationId);
  const move = await findMove(client, payload.moveId);
  if (move?.location_id !== locationId.toLowerCase()) {
    return { outcome: 'dropped', reason: 'target_missing' };
  }
  const box = await presenceOf(client, 'thing', payload.containerId);
  const destination = move.to_location_id ?? move.location_id;
  if (
    box.locationId !== locationId.toLowerCase() &&
    !(box.state === 'live' && box.locationId === destination)
  ) {
    return { outcome: 'dropped', reason: 'target_missing' };
  }
  if (box.state !== 'live') return goneDrop('thing', payload.containerId, box);
  const placeId = payload.placeId;
  const gone = placeId
    ? await requireLive(client, [{ type: 'place', id: placeId }], destination)
    : null;
  if (gone && destination !== locationId.toLowerCase()) {
    return { outcome: 'dropped', reason: 'target_missing' };
  }
  if (gone) return gone;
  const opts = { at: takenAt };
  const out =
    payload.state === 'unpacked'
      ? await unpackBox(
          ctx,
          payload.moveId,
          payload.containerId,
          payload.placeId ? { placeId: payload.placeId } : {},
          opts,
        )
      : await updateBox(ctx, payload.moveId, payload.containerId, { state: payload.state }, opts);
  return {
    outcome: 'applied',
    ...(out.changed ? {} : { reason: 'superseded' }),
    entity: { type: 'thing', id: payload.containerId.toLowerCase() },
  };
};
