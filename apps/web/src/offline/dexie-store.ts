/**
 * The Dexie `OfflineStore`, plus the engine-facing `SyncStore` methods. It passes the
 * same contract suite as `MemoryStore` (test/store-contract.ts). Loaded lazily (open.ts).
 *
 * - **Snapshot pages** apply in one transaction: a page is all or nothing, and the cursor moves
 *   only with its rows (T12's watermark re-sends anything committed during a pass, so a page
 *   applied twice is harmless: rows are upserted).
 * - **Optimistic rows** are `applyOptimistic` from store.ts over the rows a query found plus the
 *   rows the queue touches, exactly as `MemoryStore` does, so both stores show the same thing.
 * - **Quota.** A write that doesn't fit empties the thumbnail cache and is retried once; then it
 *   throws `StorageFullError` (persist.ts).
 */
import {
  comparePlaceSiblings,
  KEPT_VERSION,
  PAYLOAD_VERSION,
  type QueueItem,
  removedFromLocation,
  type SnapRemoved,
  type SnapshotPage,
  type SnapTag,
  type SnapThing,
} from '@kept/shared';
import Dexie, { type DexieOptions } from 'dexie';
import {
  type BlobRow,
  KeptDb,
  type MetaKey,
  type NoticeRow,
  type QueueRow,
  type SharedRow,
  SNAPSHOT_META_KEYS,
  SNAPSHOT_TABLES,
  type ThingRow,
} from './db';
import { indexWord, matchesAll, queryWords } from './local-search';
import { isQuotaError, StorageFullError } from './persist';
import { localDrop, toItem } from './send-queue';
import {
  applyOptimistic,
  type CodeHit,
  codesKey,
  codeTouched,
  filesAccepted,
  hasRecoverableChange,
  type LegacyHit,
  type LegacySource,
  LOCAL_SYNC_FAILED,
  type LocalBlob,
  legacyCodesByThing,
  legacyKey,
  printedThings,
  type QueueEntry,
  type QueueResult,
  type QueueState,
  RESTORE_EPOCH_MISMATCH,
  reissuedHit,
  type SharedInto,
  type SyncNotice,
  shownCodeOf,
  shownCodes,
  termsOf,
  UNANSWERED,
  withQueuedTags,
} from './store';
import type { StoredBlob, SyncStore } from './sync-store';

const UNANSWERED_STATES = [...UNANSWERED];
/** Entries whose effect shows on the phone: unanswered, and applied until a snapshot has it. */
const OVERLAID_STATES = [...UNANSWERED_STATES, 'applied'];

const toEntry = (r: QueueRow): QueueEntry => {
  const { settledAt: _s, ...rest } = r;
  return rest as QueueEntry;
};
const stripTerms = ({ terms: _t, ...t }: ThingRow): SnapThing => t;

export class DexieStore implements SyncStore {
  readonly db: KeptDb;

  constructor(
    readonly userId: string,
    private readonly clientVersion: string = KEPT_VERSION,
    options?: DexieOptions,
  ) {
    this.db = new KeptDb(userId, options);
  }

  // ----- snapshot ------------------------------------------------------------------------------

  async applySnapshot(page: SnapshotPage): Promise<void> {
    const db = this.db;
    const thingRows: ThingRow[] = [];
    const deletedThings: string[] = [];
    for (const t of page.changes.things) {
      if (t.deleted) deletedThings.push(t.id);
      else thingRows.push({ ...t, terms: termsOf(t) });
    }
    await this.withRoom(() =>
      db.transaction(
        'rw',
        [
          db.locations,
          db.places,
          db.things,
          db.codes,
          db.legacyCodes,
          db.types,
          db.meta,
          db.extras,
          db.extraDocs,
          db.extraDocDownloads,
          db.keptOffline,
        ],
        async () => {
          await db.locations.bulkPut(page.locations);
          if (page.types.items) {
            await db.types.clear();
            await db.types.bulkPut(page.types.items);
          }
          await db.places.bulkPut(page.changes.places.filter((p) => !p.deleted));
          await db.places.bulkDelete(page.changes.places.filter((p) => p.deleted).map((p) => p.id));
          if (page.resetThings) await db.things.clear();
          await db.things.bulkPut(thingRows);
          await db.things.bulkDelete(deletedThings);
          await db.codes.bulkPut(page.changes.codes);
          await db.legacyCodes.bulkPut(
            page.changes.legacyCodes.map((c) => ({ ...c, key: legacyKey(c) })),
          );
          // A tombstone says "no longer in that location" (SnapRemoved): a row the phone now
          // holds in another location (moved there, in this page or an earlier one) stays.
          const gone = (type: SnapRemoved['entityType']) =>
            page.removed.filter((r) => r.entityType === type);
          const heldThere = async (
            table: typeof db.things | typeof db.places | typeof db.codes,
            rows: SnapRemoved[],
          ) => {
            const held = await table.bulkGet(rows.map((r) => r.entityId));
            return rows.filter((r, i) => removedFromLocation(held[i], r));
          };
          const things = await heldThere(db.things, gone('thing'));
          const places = await heldThere(db.places, gone('place'));
          await db.things.bulkDelete(things.map((r) => r.entityId));
          await db.places.bulkDelete(places.map((r) => r.entityId));
          await db.codes.bulkDelete(
            (await heldThere(db.codes, gone('code'))).map((r) => r.entityId),
          );
          // A legacy code gone or come changes its thing's search terms, not its row.
          const goneLegacy = gone('legacy_code').map((r) => r.entityId);
          const codeThings = [
            ...page.changes.legacyCodes,
            ...(await db.legacyCodes.bulkGet(goneLegacy)),
          ].flatMap((c) => (c?.thingId ? [c.thingId] : []));
          await db.legacyCodes.bulkDelete(goneLegacy);
          // What pointed at them in that location left or went with them.
          for (const [loc, ids] of byLocation([...gone('thing'), ...gone('place')])) {
            const points = (c: { thingId: string | null; placeId: string | null }) =>
              ids.has(c.thingId ?? '') || ids.has(c.placeId ?? '');
            await db.codes.where('locationId').equals(loc).filter(points).delete();
            await db.legacyCodes.where('locationId').equals(loc).filter(points).delete();
          }
          for (const loc of page.revokedLocationIds) {
            await db.locations.delete(loc);
            for (const table of [db.places, db.things, db.codes, db.legacyCodes])
              await table.where('locationId').equals(loc).delete();
            // What was kept offline there goes too (D159, D181).
            await db.extras.where('locationId').equals(loc).delete();
            await db.extraDocs.where('locationId').equals(loc).delete();
            await db.extraDocDownloads.where('locationId').equals(loc).delete();
            await db.keptOffline.delete(loc);
          }
          // A code claimed since the thing's row was sent shows on it, and finds it (shownCodeOf);
          // its legacy and own codes find it too (D208), whichever of them this page brought.
          const touched = [...new Set([...codeTouched(page), ...codeThings])];
          if (touched.length > 0) {
            const touchedCodes = await db.codes.where('thingId').anyOf(touched).toArray();
            const shown = shownCodes(touchedCodes);
            const printed = printedThings(touchedCodes);
            const codes = legacyCodesByThing(
              await db.legacyCodes.where('thingId').anyOf(touched).toArray(),
            );
            const fixed: ThingRow[] = [];
            for (const row of await db.things.bulkGet(touched)) {
              if (!row) continue;
              const t = {
                ...stripTerms(row),
                shortCode: shownCodeOf(row, shown),
                labelPrinted: printed.has(codesKey(row)),
              };
              const terms = termsOf(t, codes.get(codesKey(t)));
              const same =
                t.shortCode === row.shortCode &&
                t.labelPrinted === (row.labelPrinted === true) &&
                terms.length === row.terms.length &&
                terms.every((w, i) => w === row.terms[i]);
              if (!same) fixed.push({ ...t, terms });
            }
            await db.things.bulkPut(fixed);
          }
          await db.meta.bulkPut([
            { key: 'cursor', value: page.nextCursor },
            { key: 'asOf', value: page.asOf },
            { key: 'typesHash', value: page.types.hash },
            // #209: the tags come only when their hash changed; an older server sends none.
            ...(page.tags ? [{ key: 'tagsHash' as const, value: page.tags.hash }] : []),
            ...(page.tags?.items ? [{ key: 'tags' as const, value: page.tags.items }] : []),
            { key: 'truncated', value: page.truncated === true },
            {
              key: 'serverPayloadWindow',
              value: { min: page.minPayloadVersion, max: page.payloadVersion },
            },
          ]);
        },
      ),
    );
  }

  async cursor() {
    return ((await this.meta('cursor')) as string | undefined) ?? null;
  }
  async asOf() {
    return ((await this.meta('asOf')) as string | undefined) ?? null;
  }
  async tags() {
    const base = ((await this.meta('tags')) as SnapTag[] | undefined) ?? [];
    const queue = (await this.db.queue.where('state').anyOf(OVERLAID_STATES).toArray()).map(
      toEntry,
    );
    return withQueuedTags(base, queue, await this.db.locations.toArray());
  }
  async locations() {
    return this.db.locations.toArray();
  }
  async placesOf(locationId: string) {
    const rows = await this.db.places.where('locationId').equals(locationId).toArray();
    return rows.sort(comparePlaceSiblings);
  }

  async contentsOf(target: { placeId?: string; containerId?: string }) {
    const base =
      target.containerId !== undefined
        ? await this.db.things.where('containerId').equals(target.containerId).toArray()
        : target.placeId !== undefined
          ? await this.db.things.where('placeId').equals(target.placeId).toArray()
          : await this.db.things.filter((t) => t.placeId === null).toArray();
    const rows = await this.overlaid(base);
    return rows.filter((t) =>
      target.containerId !== undefined
        ? t.containerId === target.containerId
        : t.placeId === (target.placeId ?? null) && t.containerId === null,
    );
  }

  async thing(id: string) {
    const row = await this.db.things.get(id);
    return (await this.overlaid(row ? [row] : [])).find((t) => t.id === id);
  }

  async metered(locationIds: readonly string[]) {
    if (locationIds.length === 0) return [];
    const base = await this.db.things
      .where('locationId')
      .anyOf([...locationIds])
      .filter((t) => (t.meters?.length ?? 0) > 0)
      .toArray();
    const here = new Set(locationIds);
    // The overlay may move one out, or trash it, meanwhile.
    return (await this.overlaid(base)).filter(
      (t) => here.has(t.locationId) && !t.deleted && (t.meters?.length ?? 0) > 0,
    );
  }

  async byCode(code: string): Promise<CodeHit | undefined> {
    const c = await this.db.codes.get(code);
    if (c && c.state !== 'retired') {
      if (c.state === 'blank') return { kind: 'blank', locationId: c.locationId };
      if (c.thingId)
        return {
          kind: 'thing',
          id: c.thingId,
          locationId: c.locationId,
          ...(c.superseded ? { superseded: true } : {}),
        };
      if (c.placeId)
        return {
          kind: 'place',
          id: c.placeId,
          locationId: c.locationId,
          ...(c.superseded ? { superseded: true } : {}),
        };
    }
    const t = await this.db.things.where('shortCode').equals(code).first();
    if (t) return { kind: 'thing', id: t.id, locationId: t.locationId };
    return reissuedHit(await this.byLegacy('kept', code));
  }

  async byLegacy(source: LegacySource, code: string): Promise<LegacyHit[]> {
    const rows = await this.db.legacyCodes.where('[source+code]').equals([source, code]).toArray();
    return rows.map((c) => ({
      locationId: c.locationId,
      ...(c.thingId ? { thingId: c.thingId } : {}),
      ...(c.placeId ? { placeId: c.placeId } : {}),
    }));
  }

  async search(q: string, limit: number) {
    const words = queryWords(q);
    const first = indexWord(words);
    if (first === undefined) return [];
    const base = await this.db.things.where('terms').startsWith(first).distinct().toArray();
    const rows = await this.overlaid(base);
    const codes = legacyCodesByThing(
      await this.db.legacyCodes
        .where('thingId')
        .anyOf(rows.map((t) => t.id))
        .toArray(),
    );
    return rows
      .filter((t) => matchesAll(termsOf(t, codes.get(codesKey(t))), words))
      .slice(0, limit);
  }

  async byTags(tagIds: readonly string[], limit: number) {
    // No index on tags: the phone's things are scanned (at most SYNC_LIMITS.snapshotThings), and
    // those a queued tag change touches are laid over (touchedIds).
    const base = await this.db.things.filter((t) => (t.tagIds?.length ?? 0) > 0).toArray();
    return (await this.overlaid(base))
      .filter((t) => !t.deleted && (t.tagIds ?? []).some((g) => tagIds.includes(g)))
      .slice(0, limit);
  }

  // ----- queue ---------------------------------------------------------------------------------

  async enqueue(
    item: Omit<QueueItem, 'clientVersion' | 'payloadVersion'>,
    blobs: LocalBlob[],
  ): Promise<void> {
    // Read the bytes before the transaction: awaiting anything but IndexedDB inside it commits it.
    const files = await Promise.all(
      blobs.map(async (b) => ({
        id: b.id,
        kind: b.kind,
        sha256: b.sha256,
        type: b.blob.type,
        bytes: await b.blob.arrayBuffer(),
      })),
    );
    const db = this.db;
    await this.withRoom(() =>
      db.transaction('rw', db.queue, db.blobs, async () => {
        if ((await db.queue.where('idempotencyKey').equals(item.idempotencyKey).count()) > 0)
          return;
        const seq = await db.queue.add({
          ...item,
          clientVersion: this.clientVersion,
          payloadVersion: PAYLOAD_VERSION,
          state: 'pending',
        });
        await db.blobs.bulkPut(files.map((f): BlobRow => ({ ...f, queueSeq: seq, uploaded: 0 })));
      }),
    );
  }

  async pending() {
    const rows = await this.db.queue.where('state').anyOf(UNANSWERED_STATES).toArray();
    return rows.sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0)).map(toEntry);
  }

  async pendingKeys(idempotencyKeys: readonly string[]) {
    if (idempotencyKeys.length === 0) return new Set<string>();
    const rows = await this.db.queue.where('idempotencyKey').anyOf(idempotencyKeys).toArray();
    return new Set(
      rows.filter((row) => UNANSWERED.has(row.state)).map((row) => row.idempotencyKey),
    );
  }

  async unqueue(idempotencyKeys: string[]): Promise<string[]> {
    const db = this.db;
    // One transaction: an op the engine has already marked `uploading` or `sent` stays (the
    // engine re-reads what it marked before sending, so nothing taken back here is sent).
    return db.transaction('rw', db.queue, db.blobs, async () => {
      const rows = await db.queue.where('idempotencyKey').anyOf(idempotencyKeys).toArray();
      const gone = rows
        .filter((e) => e.state === 'pending' || e.state === 'blocked')
        .sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));
      for (const e of gone) {
        if (e.seq === undefined) continue;
        await db.blobs.where('queueSeq').equals(e.seq).delete();
        await db.queue.delete(e.seq);
      }
      return gone.map((e) => e.idempotencyKey);
    });
  }

  async counts() {
    const { db } = this;
    return db.transaction('r', db.queue, async () => {
      const state = db.queue.where('state');
      const [waiting, uploading, sent, needsAttention] = await Promise.all([
        state.equals('pending').count(),
        state.equals('uploading').count(),
        state.equals('sent').count(),
        state
          .anyOf('needs_review', 'dropped')
          .filter((e) => !e.noticeDismissed)
          .count(),
      ]);
      return { waiting, uploading: uploading + sent, needsAttention };
    });
  }

  // ----- tray, notices, shares -----------------------------------------------------------------

  async tray() {
    return (await this.db.tray.orderBy('addedAt').toArray()).map((r) => r.thingId);
  }
  async setTray(ids: string[]) {
    const start = Date.now();
    const rows = [...new Set(ids)].map((thingId, i) => ({ thingId, addedAt: start + i }));
    await this.db.transaction('rw', this.db.tray, async () => {
      await this.db.tray.clear();
      await this.db.tray.bulkPut(rows);
    });
  }
  async notices(): Promise<SyncNotice[]> {
    return (await this.db.notices.toArray()) as SyncNotice[];
  }

  async putShared(share: SharedInto) {
    const files = await Promise.all(
      share.files.map(async (f) => ({
        name: f.name,
        type: f.type,
        bytes: await f.blob.arrayBuffer(),
      })),
    );
    const row: SharedRow = { ...share, files };
    await this.withRoom(() => this.db.shared.put(row));
  }
  async shared(id: string): Promise<SharedInto | undefined> {
    const row = await this.db.shared.get(id);
    if (!row) return undefined;
    return {
      ...row,
      files: row.files.map((f) => ({
        name: f.name,
        type: f.type,
        blob: new Blob([f.bytes], { type: f.type }),
      })),
    };
  }
  async dropShared(id: string) {
    await this.db.shared.delete(id);
  }

  /**
   * A 401 (D210): the cached inventory goes, the person's own unanswered ops and files stay,
   * locked until someone signs in. Never deletes the database file.
   */
  async wipeCache() {
    const { clearCache } = await import('./wipe');
    await clearCache(this.db);
  }

  /** A cursor the server refused: the snapshot's copy and its meta go; the queue stays. */
  async resetSnapshot() {
    const db = this.db;
    const tables = SNAPSHOT_TABLES.map((name) => db.table(name));
    await db.transaction('rw', [...tables, db.meta], async () => {
      for (const t of tables) await t.clear();
      await db.meta.bulkDelete([...SNAPSHOT_META_KEYS]);
    });
  }

  async holdQueueForRestore(epoch: string) {
    const db = this.db;
    const tables = SNAPSHOT_TABLES.map((name) => db.table(name));
    await db.transaction('rw', [...tables, db.meta, db.queue, db.notices, db.blobs], async () => {
      await this.resetSnapshot();
      const entries = (await this.entries()).filter(
        (entry) => UNANSWERED.has(entry.state) || entry.result?.reason === LOCAL_SYNC_FAILED,
      );
      // An earlier network failure may already have shown a Retry button. Replace that notice.
      await db.notices.filter((notice) => notice.result?.reason === LOCAL_SYNC_FAILED).delete();
      for (const entry of entries) await this.settle(localDrop(entry, RESTORE_EPOCH_MISMATCH));
      await this.setMeta('syncEpoch', epoch);
    });
  }

  /** Signed in again as this store's person: the kept queue may go (D210). */
  async unlock() {
    await this.db.meta.delete('lockedAt');
  }

  /**
   * Deletes the whole database (D181), then lets it reopen empty on the next call, so the same
   * store keeps working (the contract suite, and a sign-in as someone else on the same tab).
   */
  async wipe() {
    await this.db.delete({ disableAutoOpen: false });
  }

  // ----- SyncStore: what the engine needs beyond the screens' interface ------------------------

  async entries(): Promise<QueueEntry[]> {
    return (await this.db.queue.orderBy('seq').toArray()).map(toEntry);
  }

  async sendSnapshot() {
    const { db } = this;
    return db.transaction('r', db.queue, async () => {
      const [entries, dropped] = await Promise.all([
        this.pending(),
        db.queue.where('state').equals('dropped').toArray(),
      ]);
      return {
        entries,
        droppedKeys: new Set(dropped.map((row) => row.idempotencyKey)),
        heldKeys: new Set(
          dropped
            .filter((row) => row.result?.reason === LOCAL_SYNC_FAILED)
            .map((row) => row.idempotencyKey),
        ),
      };
    });
  }

  async hasEntry(seq: number) {
    return (await this.db.queue.where('seq').equals(seq).count()) > 0;
  }

  /** Mark only live unanswered rows, in the same transaction as taking the wire selection. */
  async markSent(seqs: number[]): Promise<QueueEntry[]> {
    const { db } = this;
    return db.transaction('rw', db.queue, async () => {
      const rows = (await db.queue.bulkGet(seqs))
        .filter((row) => row !== undefined)
        .filter((row) => UNANSWERED.has(row.state) && row.state !== 'blocked')
        .map((row) => ({ ...row, state: 'sent' as const }));
      await db.queue.bulkPut(rows);
      return rows.map(toEntry);
    });
  }

  async blobsOf(seq: number): Promise<StoredBlob[]> {
    const rows = await this.db.blobs.where('queueSeq').equals(seq).toArray();
    return rows.map((r) => ({
      id: r.id,
      kind: r.kind,
      sha256: r.sha256,
      blob: new Blob([r.bytes], { type: r.type }),
      uploaded: r.uploaded === 1,
    }));
  }

  async unuploadedSeqs(): Promise<Set<number>> {
    const keys = await this.db.blobs
      .where('[uploaded+queueSeq]')
      .between([0, Dexie.minKey], [0, Dexie.maxKey], true, true)
      .uniqueKeys();
    const pending = new Set<number>();
    for (const key of keys) {
      if (Array.isArray(key) && typeof key[1] === 'number') pending.add(key[1]);
    }
    return pending;
  }

  async markUploaded(blobId: string) {
    await this.db.blobs.update(blobId, { uploaded: 1 });
  }

  async setState(seqs: number[], state: QueueState) {
    await this.db.queue.where('seq').anyOf(seqs).modify({ state });
  }

  async setPayload(seq: number, payload: unknown, payloadVersion: number) {
    await this.db.queue.update(seq, { payload, payloadVersion });
  }

  async settle(result: QueueResult, state: QueueState = result.outcome): Promise<void> {
    const db = this.db;
    await db.transaction('rw', [db.queue, db.blobs, db.notices, db.meta], async () => {
      const entry = await db.queue.where('idempotencyKey').equals(result.idempotencyKey).first();
      if (entry?.seq === undefined) return;
      if (result.partialFailures !== undefined) {
        await db.queue.update(entry.seq, { state, result });
        return;
      }
      await db.queue.update(entry.seq, { state, result, settledAt: Date.now() });
      const files = db.blobs.where('queueSeq').equals(entry.seq);
      if (filesAccepted(result)) await files.delete();
      if (result.outcome === 'applied') {
        if (entry.op === 'create_thing' && result.entity?.shortCode) {
          const list = ((await db.meta.get('printPending'))?.value as string[] | undefined) ?? [];
          if (!list.includes(result.entity.id))
            await db.meta.put({ key: 'printPending', value: [...list, result.entity.id] });
        }
        return;
      }
      await db.notices.add({
        at: new Date().toISOString(),
        kind: result.outcome === 'dropped' ? 'dropped' : 'needs_review',
        idempotencyKey: result.idempotencyKey,
        result,
        ...((await files.count()) > 0 ? { hasLocalFiles: true } : {}),
      });
    });
  }

  async addNotice(notice: Omit<SyncNotice, 'id' | 'at'>) {
    const db = this.db;
    await db.transaction('rw', db.notices, async () => {
      // One "Update Kept to finish syncing" at a time, however many runs are refused.
      if (
        notice.kind === 'outdated' &&
        (await db.notices.filter((n) => n.kind === 'outdated').count()) > 0
      )
        return;
      await db.notices.add({ ...notice, at: new Date().toISOString() } as NoticeRow);
    });
  }

  async noticeFiles(id: number): Promise<LocalBlob[]> {
    const notice = await this.db.notices.get(id);
    if (!notice?.hasLocalFiles || !notice.idempotencyKey) return [];
    const entry = await this.db.queue.where('idempotencyKey').equals(notice.idempotencyKey).first();
    return entry?.seq === undefined ? [] : this.blobsOf(entry.seq);
  }

  async recoveryNoticeItem(id: number) {
    const { db } = this;
    return db.transaction('r', db.notices, db.queue, async () => {
      const notice = await db.notices.get(id);
      if (!notice?.idempotencyKey || !hasRecoverableChange(notice.result?.reason)) return;
      const row = await db.queue.where('idempotencyKey').equals(notice.idempotencyKey).first();
      return row && toItem(toEntry(row));
    });
  }

  async retryHeldChange(id: number): Promise<boolean> {
    const { db } = this;
    return db.transaction('rw', db.notices, db.queue, async () => {
      const notice = await db.notices.get(id);
      if (!notice?.idempotencyKey || notice.result?.reason !== LOCAL_SYNC_FAILED) return false;
      const row = await db.queue.where('idempotencyKey').equals(notice.idempotencyKey).first();
      if (row?.seq === undefined || row.state !== 'dropped') return false;
      await db.queue.update(row.seq, { state: 'pending', result: undefined, settledAt: undefined });
      await db.notices.delete(id);
      return true;
    });
  }

  async dismissNotice(id: number, discardFiles = false) {
    const db = this.db;
    await db.transaction('rw', [db.notices, db.queue, db.blobs], async () => {
      const n = await db.notices.get(id);
      if (!discardFiles && (n?.hasLocalFiles || hasRecoverableChange(n?.result?.reason))) return;
      await db.notices.delete(id);
      if (!n?.idempotencyKey) return;
      // The person has seen the answer: the entry leaves "needs attention".
      const entry = await db.queue.where('idempotencyKey').equals(n.idempotencyKey).first();
      if (entry?.seq === undefined || (entry.state !== 'dropped' && entry.state !== 'needs_review'))
        return;
      const dependent =
        entry.state === 'dropped' &&
        (await db.queue
          .filter(
            (e) =>
              (UNANSWERED.has(e.state) || e.result?.reason === LOCAL_SYNC_FAILED) &&
              (e.dependsOn ?? []).includes(entry.idempotencyKey),
          )
          .first());
      await db.blobs.where('queueSeq').equals(entry.seq).delete();
      if (dependent) await db.queue.update(entry.seq, { noticeDismissed: true });
      else await db.queue.delete(entry.seq);
    });
  }

  async clearOutdated() {
    await this.db.notices.filter((n) => n.kind === 'outdated').delete();
  }

  /**
   * After a complete snapshot pass that started at `passStartedAt`: applied entries answered
   * before it are in the snapshot now, so their overlay (and "ID pending") can go.
   */
  async pruneApplied(passStartedAt: number) {
    const queue = this.db.queue;
    await this.db.transaction('rw', queue, async () => {
      await queue
        .where('state')
        .equals('applied')
        .and((e) => (e.settledAt ?? 0) < passStartedAt)
        .delete();
      const dismissed = await queue
        .where('state')
        .equals('dropped')
        .filter((e) => !!e.noticeDismissed)
        .toArray();
      if (!dismissed.length) return;
      const dependencies = new Set<string>();
      await queue
        .filter((e) => UNANSWERED.has(e.state) || e.result?.reason === LOCAL_SYNC_FAILED)
        .each((e) => {
          for (const key of e.dependsOn ?? []) dependencies.add(key);
        });
      await queue.bulkDelete(
        dismissed.flatMap((e) =>
          e.seq !== undefined && !dependencies.has(e.idempotencyKey) ? [e.seq] : [],
        ),
      );
    });
  }

  async meta(key: MetaKey): Promise<unknown> {
    return (await this.db.meta.get(key))?.value;
  }
  async setMeta(key: MetaKey, value: unknown) {
    await this.db.meta.put({ key, value });
  }

  /** Frees the thumbnail cache, the one thing on the phone that can always be fetched again. */
  async freeThumbs() {
    await this.db.thumbs.clear();
  }

  // ----- internals -----------------------------------------------------------------------------

  /** Rows with the queue's optimistic changes laid over them (as `MemoryStore.view()`). */
  private async overlaid(base: ThingRow[]): Promise<SnapThing[]> {
    const queue = (await this.db.queue.where('state').anyOf(OVERLAID_STATES).toArray())
      .sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0))
      .map(toEntry);
    const rows = new Map<string, SnapThing>(base.map((t) => [t.id, stripTerms(t)]));
    const touched = new Set<string>();
    for (const e of queue) for (const id of touchedIds(e)) if (!rows.has(id)) touched.add(id);
    if (touched.size > 0) {
      for (const t of await this.db.things.bulkGet([...touched]))
        if (t) rows.set(t.id, stripTerms(t));
    }
    for (const e of queue) applyOptimistic(rows, e);
    return [...rows.values()];
  }

  /** Runs a write; on a quota failure, frees the thumbnails and tries once more (persist.ts). */
  private async withRoom<T>(write: () => Promise<T>): Promise<T> {
    try {
      return await write();
    } catch (e) {
      if (!isQuotaError(e)) throw e;
      await this.freeThumbs();
      try {
        return await write();
      } catch (again) {
        if (isQuotaError(again)) throw new StorageFullError();
        throw again;
      }
    }
  }
}

/** Removed ids by the location they left. */
function byLocation(rows: SnapRemoved[]): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const r of rows) out.set(r.locationId, (out.get(r.locationId) ?? new Set()).add(r.entityId));
  return out;
}

/** The thing ids a queued op shows on (a capture's new id, a move's things, a box unpacked into
 * a room, D251). */
function touchedIds(e: QueueEntry): string[] {
  const p = (e.payload ?? {}) as {
    id?: unknown;
    thingIds?: unknown;
    containerId?: unknown;
    placeId?: unknown;
  };
  if (e.op === 'create_thing' && typeof p.id === 'string') return [p.id];
  if ((e.op === 'move' || e.op === 'tag_things') && Array.isArray(p.thingIds))
    return p.thingIds.filter((x): x is string => typeof x === 'string');
  if (e.op === 'move_box' && typeof p.containerId === 'string' && typeof p.placeId === 'string')
    return [p.containerId];
  return [];
}

/** The Dexie store for a user (open.ts calls this after the dynamic import). */
export function createDexieStore(userId: string, clientVersion?: string, options?: DexieOptions) {
  return new DexieStore(userId, clientVersion, options);
}
