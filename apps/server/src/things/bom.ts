import { BomCheckBody, BomCheckResult, type BomInventoryItem, matchBom } from '@kept/shared';
import type pg from 'pg';
import type { z } from 'zod';
import type { KeptApp } from '../http/app.js';
import type { InventoryDeps } from '../http/routes.js';
import { scopedRead } from '../http/write.js';
import { shownCodeSql } from '../labels/printed-sql.js';
import { requireMembership } from '../locations/access.js';
import { namedOrShown } from '../locations/hidden.js';
import { pathSql, STATE_SQL } from '../search/query.js';
import type { PathStep } from './view.js';

type StockRow = BomInventoryItem & { locationId: string };

async function checkInventory(client: pg.ClientBase, body: z.infer<typeof BomCheckBody>) {
  const locationId = body.locationId?.toLowerCase();
  if (locationId) await requireMembership(client, locationId);

  // Read only matchable public fields under the same location scope as the Things list. Archived
  // and otherwise unavailable things remain useful leads but contribute zero to the stock total.
  const { rows } = await client.query<StockRow>(
    `SELECT t.id, t.location_id AS "locationId", t.name, t.model, t.barcode, t.aliases,
            ${shownCodeSql('thing_id', 't.id')} AS "shortCode",
            (CASE WHEN t.lifecycle = 'in_use' AND NOT t.location_uncertain
                   AND t.condition IS DISTINCT FROM 'broken'
                   AND NOT (${STATE_SQL.lent} OR ${STATE_SQL.borrowed} OR ${STATE_SQL.in_repair})
                   THEN t.quantity ELSE 0 END)::float8 AS quantity
       FROM public.things t
      WHERE t.deleted_at IS NULL AND t.lifecycle IN ('in_use', 'archived')
        AND t.review_state = 'confirmed' AND NOT t.capture_review_only AND t.name IS NOT NULL
        AND ${namedOrShown('t.location_id', '$1')}`,
    [locationId ?? null],
  );
  const matches = matchBom(body.lines, rows);
  const ids = [...new Set(matches.flatMap((row) => row.candidates.map(({ item }) => item.id)))];
  const paths = new Map<string, string[]>();
  if (ids.length) {
    const { rows } = await client.query<{ id: string; path: PathStep[] }>(
      `SELECT t.id, ${pathSql('t.place_id', 't.container_id')} AS path
         FROM public.things t WHERE t.id = ANY ($1::uuid[]) AND t.deleted_at IS NULL`,
      [ids],
    );
    for (const { id, path } of rows) {
      paths.set(
        id,
        path.filter((step) => !step.isUnplaced && step.name).map((step) => step.name),
      );
    }
  }
  return {
    rows: matches.map(({ candidates, ...row }) => ({
      ...row,
      candidates: candidates.map(({ item: { aliases: _aliases, ...item }, reason, available }) => ({
        ...item,
        quantity: available,
        path: paths.get(item.id) ?? [],
        reason,
      })),
    })),
  };
}

export function bomRoutes(app: KeptApp, { pools }: InventoryDeps): void {
  app.post(
    '/api/v1/things/bom-check',
    { bodyLimit: 384 * 1024, schema: { body: BomCheckBody, response: { 200: BomCheckResult } } },
    (req) => scopedRead(pools, req, (_tx, client) => checkInventory(client, req.body)),
  );
}
