import { LabelPrintSettingsSchema, resolveLabelTemplate, ThermalLayoutSchema } from '@kept/shared';
import type pg from 'pg';
import { z } from 'zod';
import { actorOf } from '../audit/actor.js';
import { audited } from '../audit/audited.js';
import { AppError, notFound } from '../http/errors.js';
import { locationModuleSet } from '../http/modules.js';
import { type Ctx, requireRole } from '../things/service.js';
import { CreateBatchBody, createBatch, dismissBatch } from './service.js';

const kind = z.enum(['thing', 'place']);
const target = { locationId: z.uuid(), kind, recordId: z.uuid() };
const maxQueueSize = 500;

export const QueueAction = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('add'), ...target }),
  z.strictObject({ action: z.literal('remove'), ...target }),
  z.strictObject({
    action: z.literal('prepare'),
    locationId: target.locationId,
    kind,
    stock: CreateBatchBody.shape.stock,
    recordId: target.recordId.optional(),
    thermal: CreateBatchBody.shape.thermal,
  }),
]);
export const QueueEntry = z.object({
  ...target,
  batchId: z.uuid().nullable(),
  name: z.string().nullable(),
  available: z.boolean(),
  lastUsed: LabelPrintSettingsSchema.optional(),
});
export const QueueResult = z.object({
  items: z.array(QueueEntry),
  batchId: z.uuid().optional(),
});
type Entry = z.infer<typeof QueueEntry>;

export async function readPrintQueue(client: pg.ClientBase): Promise<Entry[]> {
  const { rows } = await client.query<
    Omit<Entry, 'lastUsed'> & {
      lastStock: string | null;
      lastTemplate: string | null;
      lastVariant: string | null;
      lastLayout: string | null;
    }
  >(
    `SELECT q.location_id AS "locationId", q.kind, q.record_id AS "recordId",
            q.batch_id AS "batchId", coalesce(t.name, p.name) AS name,
            (t.id IS NOT NULL OR p.id IS NOT NULL) AS available,
            last.stock AS "lastStock", last.template AS "lastTemplate",
            last.variant AS "lastVariant", last.layout AS "lastLayout"
       FROM public.label_print_queue q
       LEFT JOIN public.things t ON q.kind = 'thing' AND t.id = q.record_id
         AND t.location_id = q.location_id AND t.deleted_at IS NULL
       LEFT JOIN public.places p ON q.kind = 'place' AND p.id = q.record_id
         AND p.location_id = q.location_id AND p.deleted_at IS NULL
       LEFT JOIN LATERAL (
         SELECT b.stock, coalesce(b.template_key, b.thermal->'options'->>'template') AS template,
                b.thermal->'options'->>'variant' AS variant, b.thermal->>'layout' AS layout
           FROM public.short_ids s
           JOIN public.label_batch_codes c ON c.code = s.code AND c.location_id = s.location_id
           JOIN public.label_batches b ON b.id = c.batch_id
          WHERE s.location_id = q.location_id AND s.state = 'assigned'
            AND (s.thing_id = t.id OR s.place_id = p.id)
            AND b.printed_confirmed_at IS NOT NULL
          ORDER BY b.printed_confirmed_at DESC, b.id DESC
          LIMIT 1
       ) last ON true
      ORDER BY q.queued_at, q.record_id LIMIT $1`,
    [maxQueueSize],
  );
  return rows.map(({ lastStock, lastTemplate, lastVariant, lastLayout, ...row }) => {
    if (!lastStock || !CreateBatchBody.shape.stock.safeParse(lastStock).success) return row;
    return {
      ...row,
      lastUsed: {
        stock: lastStock,
        template: resolveLabelTemplate(
          lastStock,
          lastTemplate === 'drawer' ? { template: 'drawer' } : {},
        ),
        variant: lastVariant === 'identity' ? 'identity' : 'standard',
        layout: ThermalLayoutSchema.safeParse(lastLayout).data ?? null,
      },
    };
  });
}

export async function changePrintQueue(
  ctx: Ctx,
  publicUrl: string,
  input: z.infer<typeof QueueAction>,
): Promise<z.infer<typeof QueueResult>> {
  const { client, tx, scope } = ctx;
  const locationId = input.locationId.toLowerCase();
  await requireRole(client, locationId, 'labels.use');
  if (input.action !== 'remove' && !(await locationModuleSet(tx, locationId))?.has('labels')) {
    throw new AppError('module_off', 409);
  }
  await client.query(
    "SELECT pg_advisory_xact_lock(hashtextextended('kept.label_queue:' || kept.current_user_id()::text, 0))",
  );
  const items = await readPrintQueue(client);
  if (input.action === 'prepare') {
    const group = items.filter((row) => row.locationId === locationId && row.kind === input.kind);
    const requested = input.recordId?.toLowerCase();
    const selected = requested ? group.find((row) => row.recordId === requested) : undefined;
    if (requested && !selected?.available) throw notFound();
    const ready = group.find((row) => row.batchId);
    if (ready?.batchId) {
      if (selected && selected.batchId !== ready.batchId)
        throw new AppError('conflict', 409, 'Finish the prepared print batch first.');
      return { items, batchId: ready.batchId };
    }
    const ids = selected
      ? [selected.recordId]
      : group.filter((row) => row.available).map((row) => row.recordId);
    if (!ids.length) throw notFound();
    const kind = input.kind === 'thing' ? 'things' : 'places';
    const result = await createBatch(ctx, publicUrl, {
      locationId,
      kind,
      stock: input.stock,
      ...(input.thermal ? { thermal: input.thermal } : {}),
      ...(kind === 'things' ? { thingIds: ids } : { placeIds: ids }),
    });
    if (!('batch' in result)) throw new Error('Print queue did not create a batch');
    const { batch } = result;
    const printedIds = batch.labels.flatMap((label) => (label.targetId ? [label.targetId] : []));
    await client.query(
      `UPDATE public.label_print_queue SET batch_id = $1
        WHERE location_id = $2 AND kind = $3 AND record_id = ANY($4::uuid[])`,
      [batch.id, locationId, input.kind, printedIds],
    );
    return { items: await readPrintQueue(client), batchId: batch.id };
  }

  const recordId = input.recordId.toLowerCase();
  let changed: number | null;
  if (input.action === 'add') {
    if (
      items.some(
        (row) =>
          row.recordId === recordId && row.kind === input.kind && row.locationId === locationId,
      )
    ) {
      return { items };
    }
    if (
      items.length >= maxQueueSize &&
      !items.some((row) => row.recordId === recordId && row.kind === input.kind)
    )
      throw new AppError('conflict', 409, 'The print queue is full.');
    const table = input.kind === 'thing' ? 'things' : 'places';
    const live = input.kind === 'place' ? 'AND NOT is_unplaced' : '';
    const { rowCount } = await client.query(
      `INSERT INTO public.label_print_queue (user_id, location_id, kind, record_id)
       SELECT kept.current_user_id(), location_id, $3, id FROM public.${table}
        WHERE id = $1 AND location_id = $2 AND deleted_at IS NULL ${live}
       ON CONFLICT (user_id, kind, record_id, location_id) DO NOTHING`,
      [recordId, locationId, input.kind],
    );
    if (!rowCount) throw notFound();
    // A moved record gets a new row in its current location. The scope of a saved row is fixed.
    await client.query(
      `DELETE FROM public.label_print_queue WHERE record_id = $1 AND location_id <> $2 AND kind = $3`,
      [recordId, locationId, input.kind],
    );
    changed = rowCount;
  } else {
    const queued = items.find(
      (row) =>
        row.recordId === recordId && row.kind === input.kind && row.locationId === locationId,
    );
    if (queued?.batchId) {
      // Return the other labels to the queue so the next print excludes this record.
      await dismissBatch(ctx, publicUrl, queued.batchId);
      await client.query(
        'UPDATE public.label_print_queue SET batch_id = NULL WHERE batch_id = $1',
        [queued.batchId],
      );
    }
    const result = await client.query(
      `DELETE FROM public.label_print_queue WHERE location_id = $1 AND kind = $2 AND record_id = $3`,
      [locationId, input.kind, recordId],
    );
    changed = result.rowCount;
  }
  if (changed) {
    await audited(tx, {
      locationId,
      actor: actorOf(scope),
      action: input.action === 'add' ? 'labels.queue_add' : 'labels.queue_remove',
      entity: { type: 'label_print_queue', id: recordId },
      ...(input.action === 'add'
        ? { after: { kind: input.kind } }
        : { before: { kind: input.kind } }),
      requestId: ctx.requestId,
    });
  }
  return { items: await readPrintQueue(client) };
}
