/**
 * Sending the queue to `POST /sync/ops` (D35, D148): the rules the sync engine follows, apart
 * from where the queue is kept, so the iPhone app's SQLite queue (native/sync-queue.ts) sends by
 * the same rules as the web app's Dexie one.
 *
 * - Ops go strictly in queue order, up to 50 and 1 MiB at a time, stopping at the first entry whose files aren't
 *   up yet (`nextBatch`, queue.ts). An entry whose `dependsOn` parent was dropped on this phone
 *   is dropped without being sent.
 * - An entry is marked `sent` before the request. With no answer (offline, 5xx, a dropped
 *   connection) it stays `sent` and goes again next time, unchanged, under the same key: the
 *   server answers a replay from its ledger.
 * - A 409 `client_outdated` or `server_outdated` blocks the batch and keeps the queue.
 * - A 400 finds the op that doesn't parse by sending one at a time, and drops only that one.
 * - A 413 halves the batch or keeps the refused op with a recovery notice.
 * - A partial answer puts unanswered changes back to `pending`. If the same first
 *   unanswered change fails three times, retain it for recovery and send independent work.
 */
import {
  type QueueItem,
  SYNC_LIMITS,
  type SyncOpResult,
  type SyncOpsRequest,
  type SyncOpsResponse,
} from '@kept/shared';
import { ApiError } from '@/api/client';
import { nextBatch } from './queue';
import {
  LOCAL_REQUEST_TOO_LARGE,
  LOCAL_SYNC_FAILED,
  type QueueEntry,
  SYNC_FAILURE_LIMIT,
  type SyncNotice,
} from './store';
import type { SyncStore } from './sync-store';

/** What sending needs from a store: a subset of `SyncStore`. */
export type SendStore = Pick<
  SyncStore,
  'entries' | 'sendSnapshot' | 'unuploadedSeqs' | 'setState' | 'settle' | 'clearOutdated'
> & {
  /** Checks a held entry which may have been cancelled during the run. */
  hasEntry?(seq: number): Promise<boolean>;
  /** Durably marks the selection and returns only its surviving sent entries, in queue order. */
  markSent?(seqs: number[]): Promise<QueueEntry[]>;
  settleMany?(results: SyncOpResult[]): Promise<void>;
  addNotice(notice: Omit<SyncNotice, 'id' | 'at'>): Promise<void>;
};

export type OutdatedCode = 'client_outdated' | 'server_outdated';

export type SendOptions = {
  clientVersion: string;
  signal?: AbortSignal;
  /** Why entries left blocked by an earlier run are held, when the caller knows. */
  blockedCode?: () => OutdatedCode | null;
  /** The server refused this build or itself is too old: the batch is blocked. */
  onBlocked?: (code: OutdatedCode) => void;
  /** The server answered a batch: whatever blocked the queue before is over. */
  onAnswered?: () => void;
};

export const LOCAL_INVALID_REQUEST = 'local_invalid_request';
export { LOCAL_REQUEST_TOO_LARGE } from './store';

export class PartialSyncError extends ApiError {
  constructor() {
    super(500, 'internal', 'The server answered part of the batch.');
  }
}

const encoder = new TextEncoder();
const jsonBytes = (value: unknown) => encoder.encode(JSON.stringify(value)).byteLength;

function isRequestSchemaRefusal(error: unknown): boolean {
  // Fastify names the rejected fields. A generic 400 gives no information about the op.
  return (
    error instanceof ApiError &&
    error.status === 400 &&
    error.code === 'validation' &&
    /^Check body(?:\.|,)/.test(error.hint ?? '')
  );
}
const outdatedCode = (e: unknown): OutdatedCode | null =>
  e instanceof ApiError && (e.code === 'client_outdated' || e.code === 'server_outdated')
    ? e.code
    : null;

/** Exactly the wire fields: the server's schema is strict (SyncOpsRequestSchema). */
export function toItem(e: QueueEntry): QueueItem {
  return {
    clientVersion: e.clientVersion,
    payloadVersion: e.payloadVersion,
    clientId: e.clientId,
    idempotencyKey: e.idempotencyKey,
    op: e.op,
    takenAt: e.takenAt,
    locationId: e.locationId,
    ...(e.dependsOn ? { dependsOn: e.dependsOn } : {}),
    payload: e.payload,
  };
}

/** An answer made on the phone for an op the server never saw. */
export const localDrop = (e: QueueEntry, reason: string): SyncOpResult => ({
  clientId: e.clientId,
  idempotencyKey: e.idempotencyKey,
  outcome: 'dropped',
  reason,
});

/**
 * Sends every ready op, in order. Answers the problem that left ops blocked, or null. Throws when
 * a batch got no answer (its ops stay `sent`) or only part of one.
 */
export async function sendQueue(
  store: SendStore,
  syncOps: (body: SyncOpsRequest) => Promise<SyncOpsResponse>,
  opts: SendOptions,
): Promise<OutdatedCode | null> {
  opts.signal?.throwIfAborted();
  const { entries, droppedKeys, heldKeys } = await store.sendSnapshot();
  const needs = await store.unuploadedSeqs();
  const envelopeBytes = jsonBytes({ clientVersion: opts.clientVersion, ops: [] });
  let max: number = SYNC_LIMITS.opsPerBatch;
  let start = 0;
  while (start < entries.length) {
    opts.signal?.throwIfAborted();
    let bytes = envelopeBytes;
    const batch = nextBatch(
      entries,
      start,
      (seq) => !needs.has(seq),
      droppedKeys,
      max,
      (e) => {
        bytes += jsonBytes(toItem(e)) + Number(bytes > envelopeBytes);
        return bytes <= SYNC_LIMITS.opsBodyBytes;
      },
    );
    let send = batch.send;
    if (batch.parentDropped.length) {
      const results = batch.parentDropped.map((e) => {
        droppedKeys.add(e.idempotencyKey);
        if (!e.dependsOn?.some((key) => heldKeys.has(key))) return localDrop(e, 'parent_dropped');
        // Keep dependent work recoverable when the parent is still saved on this device.
        heldKeys.add(e.idempotencyKey);
        return localDrop(e, LOCAL_SYNC_FAILED);
      });
      await settleMany(store, results);
    }
    if (send.length === 0) {
      const held = entries[batch.end];
      if (!held) break;
      if (store.hasEntry && !(await store.hasEntry(held.seq))) {
        start = batch.end + 1;
        continue;
      }
      return entries.slice(batch.end).some((e) => e.state === 'blocked')
        ? (opts.blockedCode?.() ?? 'client_outdated')
        : null;
    }
    const selected = send.map((e) => e.seq);
    if (store.markSent) {
      send = await store.markSent(selected);
    } else {
      await store.setState(selected, 'sent');
      // An op taken back ("Undo this batch", `unqueue`) before marking is gone.
      const marked = new Set(selected);
      send = (await store.entries()).filter((e) => marked.has(e.seq) && e.state === 'sent');
    }
    if (send.length === 0) {
      start = batch.end;
      continue;
    }
    const seqs = send.map((e) => e.seq);
    const body = { clientVersion: opts.clientVersion, ops: send.map(toItem) };
    let res: SyncOpsResponse;
    try {
      opts.signal?.throwIfAborted();
      if (jsonBytes(body) > SYNC_LIMITS.opsBodyBytes) {
        throw new ApiError(413, 'payload_too_large', 'Sync request exceeds the body limit.');
      }
      res = await syncOps(body);
    } catch (e) {
      opts.signal?.throwIfAborted();
      const outdated = outdatedCode(e);
      if (outdated) {
        // Nothing in the batch was applied; the queue stays, blocked, never dropped (D148).
        await store.setState(seqs, 'blocked');
        await store.addNotice({ kind: 'outdated' });
        opts.onBlocked?.(outdated);
        return outdated;
      }
      const tooLarge = e instanceof ApiError && e.status === 413;
      if (tooLarge || isRequestSchemaRefusal(e)) {
        if (send.length > 1) {
          if (tooLarge) {
            // Keep possibly applied rows frozen while retrying a smaller prefix.
            max = Math.floor(send.length / 2);
          } else {
            await store.setState(seqs, 'pending');
            max = 1;
          }
          continue;
        }
        const [only] = send;
        if (only) {
          const reason = tooLarge ? LOCAL_REQUEST_TOO_LARGE : LOCAL_INVALID_REQUEST;
          await store.settle(localDrop(only, reason));
          droppedKeys.add(only.idempotencyKey);
        }
        start = batch.end;
        continue;
      }
      // No answer (offline, 5xx, a dropped connection): the server may have applied them, so
      // they stay `sent` (never taken back by `unqueue`, never re-written by an upgrade) and go
      // again next run with the same keys; the server answers a replay from its ledger.
      throw e;
    }
    opts.signal?.throwIfAborted();
    opts.onAnswered?.();
    await store.clearOutdated();
    await settleMany(store, res.results);
    for (const result of res.results) {
      if (result.outcome === 'dropped') droppedKeys.add(result.idempotencyKey);
    }
    start = batch.end;
    const answered = new Set(res.results.map((r) => r.idempotencyKey));
    const unanswered = send.filter((e) => !answered.has(e.idempotencyKey));
    const [failed, ...later] = unanswered;
    if (failed) {
      // Only the first unanswered op ran. The remaining ops keep their keys and order.
      if (later.length) {
        await store.setState(
          later.map((e) => e.seq),
          'pending',
        );
      }
      const failures = (failed.result?.partialFailures ?? 0) + 1;
      const result = localDrop(failed, LOCAL_SYNC_FAILED);
      if (failures < SYNC_FAILURE_LIMIT) {
        const retry = { ...result, partialFailures: failures };
        await store.settle(retry, 'pending');
        throw new PartialSyncError();
      }
      await store.settle(result);
      droppedKeys.add(failed.idempotencyKey);
      heldKeys.add(failed.idempotencyKey);
      // Revisit the unanswered suffix so children of the held change are handled locally.
      start = entries.findIndex((entry) => entry.seq === failed.seq) + 1;
    }
  }
  return null;
}

async function settleMany(store: SendStore, results: SyncOpResult[]): Promise<void> {
  if (store.settleMany) await store.settleMany(results);
  else for (const result of results) await store.settle(result);
}
