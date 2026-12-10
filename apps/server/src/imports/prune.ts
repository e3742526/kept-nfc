import { IMPORT_PRUNE_DAYS } from '@kept/shared';
import type { Pools } from '../db/pools.js';
import { withSystem } from '../db/scope.js';
import { drainBlobDeletes, enqueueBlobDeletes } from '../files/pending-deletes.js';
import { defineJob, type JobDefinition } from '../jobs/boss.js';
import { JOB_POLICIES } from '../jobs/policies.js';
import type { SystemJobDeps } from '../jobs/system.js';
import { type FileStorage, importArchiveKey } from '../storage/blob-store.js';

// Pruning abandoned import runs, aggregated by
// jobs/portability.ts. `prune-imports` runs daily as kept_system: for each run from
// kept.stale_import_runs(now() - 7 days, 200) it locks and clears the run and enqueues its
// archive for deletion in one transaction. Abandoned
// running attempts are failed before the retention window is applied, and can still be resumed.
// The archive of a finished run is deleted when its job ends; pruning
// catches what a crash, an abandoned upload or a refused archive left behind.

/** Runs per door call. */
const PRUNE_BATCH = 200;
/** At most this many batches a run: 20,000 runs, far beyond a household's. */
const PRUNE_ROUNDS = 100;

export type ImportPrune = { runs: number; archives: number; failedBlobs: string[] };

export async function pruneImports(deps: {
  pools: Pick<Pools, 'system'>;
  files: FileStorage | null | undefined;
  log: SystemJobDeps['log'];
  /** Tests move the clock; production prunes what is a week old. */
  before?: Date;
}): Promise<ImportPrune> {
  const out: ImportPrune = { runs: 0, archives: 0, failedBlobs: [] };
  const before = deps.before ?? new Date(Date.now() - IMPORT_PRUNE_DAYS * 86_400_000);
  for (let round = 0; round < PRUNE_ROUNDS; round++) {
    const stale = await withSystem(deps.pools.system, async (_tx, c) => {
      const { rows } = await c.query<{ id: string; has_archive: boolean }>(
        'SELECT id, has_archive FROM kept.stale_import_runs($1, $2)',
        [before, PRUNE_BATCH],
      );
      return rows;
    });
    let cleared = 0;
    for (const run of stale) {
      const claimed = await withSystem(deps.pools.system, async (_tx, c) => {
        const { rows } = await c.query<{ has_archive: boolean }>(
          'SELECT has_archive FROM kept.claim_stale_import($1, $2, $3)',
          [run.id, before, Boolean(deps.files)],
        );
        const claim = rows[0];
        if (claim?.has_archive) {
          await enqueueBlobDeletes(c, 'import', [importArchiveKey(run.id)]);
        }
        return Boolean(claim);
      });
      if (claimed) cleared += 1;
    }
    out.runs += cleared;
    // A batch that cleared nothing would list the same runs again.
    if (stale.length < PRUNE_BATCH || cleared === 0) break;
  }
  if (deps.files) {
    const result = await drainBlobDeletes(deps.pools.system, 'import', deps.files.blobs, deps.log);
    out.archives = result.deleted;
    out.failedBlobs = result.failed;
  }
  return out;
}

export function pruneImportJobs(deps: SystemJobDeps): JobDefinition[] {
  return [
    defineJob({
      name: 'prune-imports',
      kind: 'system',
      schedule: '53 3 * * *',
      policy: JOB_POLICIES['prune-imports'],
      handler: async () => {
        const result = await pruneImports({ pools: deps.pools, files: deps.files, log: deps.log });
        if (result.runs > 0 || result.failedBlobs.length > 0) {
          deps.log.info(
            { runs: result.runs, archives: result.archives, failed: result.failedBlobs.length },
            'prune-imports: abandoned import runs cleared',
          );
        }
        if (result.failedBlobs.length > 0) {
          throw new Error(`prune-imports: ${result.failedBlobs.length} archive deletions pending`);
        }
      },
    }),
  ];
}
