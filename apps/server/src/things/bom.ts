import { Worker } from 'node:worker_threads';
import {
  BomCheckBody,
  BomCheckResult,
  type BomInventoryItem,
  type BomLine,
  matchBom,
} from '@kept/shared';
import type pg from 'pg';
import type { z } from 'zod';
import { rateLimited } from '../auth/http.js';
import type { KeptApp } from '../http/app.js';
import { AppError } from '../http/errors.js';
import type { InventoryDeps } from '../http/routes.js';
import { scopedRead } from '../http/write.js';
import { shownCodeSql } from '../labels/printed-sql.js';
import { requireMembership } from '../locations/access.js';
import { namedOrShown } from '../locations/hidden.js';
import { pathSql, STATE_SQL } from '../search/query.js';
import type { PathStep } from './view.js';

type StockRow = BomInventoryItem & { locationId: string };

const MAX_ACTIVE_CHECKS = 2;
const MATCH_TIMEOUT_MS = 10_000;

async function readStock(client: pg.ClientBase, body: z.infer<typeof BomCheckBody>) {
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
  return rows;
}

type Matches = ReturnType<typeof matchBom<StockRow>>;

function matchInWorker(lines: BomLine[], inventory: StockRow[]): Promise<Matches> {
  const source = import.meta.url.endsWith('.ts');
  // Development and Vitest run TypeScript sources; deployed images run compiled modules.
  const entry = source
    ? new URL(
        `data:text/javascript,${encodeURIComponent(`
        import { tsImport } from ${JSON.stringify(import.meta.resolve('tsx/esm/api'))};
        await tsImport(${JSON.stringify(new URL('./bom-worker.ts', import.meta.url).href)}, import.meta.url);
      `)}`,
      )
    : new URL('./bom-worker.js', import.meta.url);
  const worker = new Worker(entry, {
    execArgv: source ? [] : ['--conditions=kept-dist'],
    workerData: { lines, inventory },
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  return new Promise<Matches>((resolve, reject) => {
    timer = setTimeout(() => reject(new AppError('internal', 503)), MATCH_TIMEOUT_MS);
    worker.once('message', resolve);
    worker.once('error', reject);
    worker.once('exit', (code) => reject(new Error(`BOM worker exited with code ${code}`)));
  }).finally(async () => {
    clearTimeout(timer);
    await worker.terminate();
  });
}

async function addPaths(client: pg.ClientBase, matches: Matches, locationId?: string) {
  const ids = [...new Set(matches.flatMap((row) => row.candidates.map(({ item }) => item.id)))];
  const paths = new Map<string, string[]>();
  if (ids.length) {
    const { rows } = await client.query<{ id: string; path: PathStep[] }>(
      `SELECT t.id, ${pathSql('t.place_id', 't.container_id')} AS path
         FROM public.things t
        WHERE t.id = ANY ($1::uuid[]) AND t.deleted_at IS NULL
          AND ${namedOrShown('t.location_id', '$2')}`,
      [ids, locationId ?? null],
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
      candidates: candidates.flatMap(
        ({ item: { aliases: _aliases, ...item }, reason, available }) => {
          const path = paths.get(item.id);
          return path ? [{ ...item, quantity: available, path, reason }] : [];
        },
      ),
    })),
  };
}

export function bomRoutes(app: KeptApp, { pools }: InventoryDeps): void {
  let active = 0;
  app.post(
    '/api/v1/things/bom-check',
    { bodyLimit: 384 * 1024, schema: { body: BomCheckBody, response: { 200: BomCheckResult } } },
    async (req, reply) => {
      if (active >= MAX_ACTIVE_CHECKS) throw rateLimited(reply, 1);
      active++;
      try {
        const { lines, locationId } = req.body;
        const inventory = await scopedRead(pools, req, (_tx, client) =>
          readStock(client, req.body),
        );
        const matches =
          inventory.length > 1_000 || inventory.length * lines.length > 10_000
            ? await matchInWorker(lines, inventory)
            : matchBom(lines, inventory);
        return await scopedRead(pools, req, (_tx, client) =>
          addPaths(client, matches, locationId?.toLowerCase()),
        );
      } finally {
        active--;
      }
    },
  );
}
