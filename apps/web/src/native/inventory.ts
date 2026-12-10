import {
  legacyCodeKey,
  newId,
  removedFromLocation,
  type SnapCode,
  type SnapLegacyCode,
  type SnapLocation,
  type SnapPlace,
  type SnapshotPage,
  type SnapTag,
  type SnapThing,
  type SnapType,
} from '@kept/shared';
import { capturePaths } from '@/api/capture/paths';
import { ApiError } from '@/api/client';
import { inventoryPaths, qs } from '@/api/inventory/paths';
import type {
  AttachmentView,
  CreateThingBody,
  Page,
  PlaceView,
  ThingView,
} from '@/api/inventory/types';
import { queryWords } from '@/offline/local-search';
import { codesKey, legacyCodesByThing, termsOf } from '@/offline/store';
import { capacitorAdapters, type PlatformAdapters } from './adapters';
import type { Connection } from './bridge';
import type { Destination } from './destination';
import { draftFields, type PendingCapture } from './outbox';
import { loadPlaceWithPhotoCache, refreshPlacePhotoCache } from './place-photo-cache';
import { rememberDestination } from './recent-destinations';

export type RecordDetail = {
  id: string;
  notes: string | null;
  attachments: Pick<AttachmentView, 'id' | 'name' | 'role'>[];
};

export const isOfflineAttachment = ({ role }: RecordDetail['attachments'][number]) =>
  role !== 'receipt' && role !== 'invoice';

export type InventoryCache = {
  asOf: string;
  truncated: boolean;
  personal?: { id: string; hide: boolean };
  locations: SnapLocation[];
  types: SnapType[];
  typesHash?: string;
  tags?: SnapTag[];
  tagsHash?: string;
  places: SnapPlace[];
  pendingPlaceIds?: string[];
  things: SnapThing[];
  codes: SnapCode[];
  legacyCodes: SnapLegacyCode[];
  details: Record<string, RecordDetail>;
};

function indexById<T extends { id: string }>() {
  const indexes = new WeakMap<readonly T[], ReadonlyMap<string, T>>();
  return (rows: readonly T[]): ReadonlyMap<string, T> => {
    const existing = indexes.get(rows);
    if (existing) return existing;
    const index = new Map<string, T>();
    // Match Array.find's first row even if a legacy cache has duplicate ids.
    for (const row of rows) {
      if (!index.has(row.id)) index.set(row.id, row);
    }
    indexes.set(rows, index);
    return index;
  };
}

const locationsById = indexById<SnapLocation>();
export const placesById = indexById<SnapPlace>();
export const thingsById = indexById<SnapThing>();

/**
 * The cache without one location and everything in it: its places, things, codes and the record
 * details of its things. Used for a location deleted on the phone and to hide Personal.
 */
export function withoutLocation(cache: InventoryCache, id: string): InventoryCache {
  const inOtherLocations = <T extends { locationId: string }>(rows: readonly T[]) =>
    rows.filter(({ locationId }) => locationId !== id);
  const places = inOtherLocations(cache.places);
  const things = inOtherLocations(cache.things);
  const remaining = new Set(things.map((thing) => thing.id));
  return {
    ...cache,
    locations: cache.locations.filter((location) => location.id !== id),
    places,
    pendingPlaceIds: cache.pendingPlaceIds?.filter((placeId) =>
      places.some((place) => place.id === placeId),
    ),
    things,
    codes: inOtherLocations(cache.codes),
    legacyCodes: inOtherLocations(cache.legacyCodes),
    details: Object.fromEntries(
      Object.entries(cache.details).filter(([key]) => remaining.has(key)),
    ),
  };
}

/**
 * What the lists, Home and search show: the cache without Personal when the person chose to hide
 * it. Personal stays while it is their only location, as Settings → Locations explains.
 */
export function shownInventory(cache: InventoryCache | undefined) {
  const personal = cache?.personal;
  if (!cache || !personal?.hide || !cache.locations.some(({ id }) => id !== personal.id))
    return cache;
  return withoutLocation(cache, personal.id);
}

export function previewUrl(url: string | null | undefined, origin: string): string | undefined {
  if (!url) return;
  try {
    const preview = new URL(url, origin);
    if (preview.protocol === 'https:' && !preview.username && !preview.password)
      return preview.href;
  } catch {
    /* An unavailable derivative falls back to the record name. */
  }
}

/**
 * Turn a short search instruction into keyword input for the existing online and offline search.
 * Keep unrecognised input and quoted names intact, including punctuation in names and codes.
 */
export function inventorySearchTerm(input: string): string {
  const literal = input.trim();
  const phrase = literal
    .replace(/[?!]+$/u, '')
    .trimEnd()
    .replace(/^(?:please|(?:can|could|would)\s+you)\s+/iu, '');
  const command =
    /^(?:find(?:\s+me)?|look\s+for|search\s+for|show\s+me|where\s+(?:is|are))(?:\s+|$)/iu;
  const prefix = command.exec(phrase);
  if (!prefix) return literal;
  const target = phrase.slice(prefix[0].length).replace(/^the(?:\s+|$)/iu, '');
  return target && /[\p{L}\p{N}]/u.test(target) ? target : literal;
}

const searchTerms = (value: string | null | undefined) => queryWords(value ?? '');

type RowTerms = { detail: RecordDetail | undefined; text: string };
type SearchIndex = { codes: Map<string, string[]>; terms: WeakMap<SnapThing, RowTerms> };
// Detail-only edits reuse the snapshot code arrays. A new code array starts a new index,
// and a replacement row or detail rebuilds only that row's normalized search text.
const searchIndexes = new WeakMap<SnapCode[], WeakMap<SnapLegacyCode[], SearchIndex>>();

function searchIndex({ codes, legacyCodes }: InventoryCache): SearchIndex {
  let byLegacyCodes = searchIndexes.get(codes);
  if (!byLegacyCodes) {
    byLegacyCodes = new WeakMap();
    searchIndexes.set(codes, byLegacyCodes);
  }
  const existing = byLegacyCodes.get(legacyCodes);
  if (existing) return existing;
  const byThing = legacyCodesByThing(legacyCodes);
  for (const code of codes) {
    if (!code.thingId || code.state !== 'assigned') continue;
    const key = codesKey({ id: code.thingId, locationId: code.locationId });
    byThing.set(key, [...(byThing.get(key) ?? []), code.code]);
  }
  const index: SearchIndex = { codes: byThing, terms: new WeakMap() };
  byLegacyCodes.set(legacyCodes, index);
  return index;
}

export function localInventorySearch(
  cache: InventoryCache,
  query: string,
  limit = 50,
): SnapThing[] {
  // The normalizers split on ASCII spaces, so a leading space anchors a prefix
  // at the start of a term. One string per row avoids retaining separate token arrays.
  const prefixes = queryWords(query).map((word) => ` ${word}`);
  const count = Math.trunc(limit) || 0;
  if (!prefixes.length || count === 0) return [];
  const index = searchIndex(cache);
  const results: SnapThing[] = [];
  for (const thing of cache.things) {
    const detail = cache.details[thing.id];
    let terms = index.terms.get(thing);
    if (!terms || terms.detail !== detail) {
      const words = [
        ...termsOf(thing, index.codes.get(codesKey(thing))),
        ...searchTerms(detail?.notes),
        ...(detail?.attachments
          .filter(isOfflineAttachment)
          .flatMap((attachment) => [
            ...searchTerms(attachment.name),
            ...searchTerms(attachment.name?.replace(/[-_.]+/g, ' ')),
          ]) ?? []),
      ];
      terms = { detail, text: ` ${words.join(' ')}` };
      index.terms.set(thing, terms);
    }
    if (!prefixes.every((prefix) => terms.text.includes(prefix))) continue;
    results.push(thing);
    if (results.length === count) break;
  }
  return count < 0 ? results.slice(0, count) : results;
}

export function inventoryPath(cache: InventoryCache, record: SnapThing | SnapPlace): string[] {
  const parts: string[] = [];
  const seen = new Set([record.id]);
  const containers = thingsById(cache.things);
  const places = placesById(cache.places);
  let parent = 'containerId' in record ? (record.containerId ?? record.placeId) : record.parentId;
  while (parent && !seen.has(parent)) {
    seen.add(parent);
    const container = containers.get(parent);
    const place = places.get(parent);
    const name = container?.name ?? place?.name;
    if (name) parts.push(name);
    parent = container?.containerId ?? container?.placeId ?? place?.parentId ?? null;
  }
  const location = locationsById(cache.locations).get(record.locationId);
  if (location) parts.push(location.name);
  return parts.reverse();
}

export function pendingForRecord(pending: readonly PendingCapture[], id: string): PendingCapture[] {
  return pending.filter((entry) => {
    try {
      const fields = draftFields(entry.capture);
      return (
        (fields.attachToThingId ??
          fields.boxId ??
          fields.placeId ??
          fields.placeCreation?.parentId) === id
      );
    } catch {
      return false;
    }
  });
}

export function withPendingPlaces(
  cache: InventoryCache | undefined,
  pending: readonly PendingCapture[],
) {
  if (!cache || !pending.length) return cache;
  const known = new Set(cache.places.map(({ id }) => id));
  const writable = new Set(
    cache.locations.filter(({ role }) => role !== 'viewer').map(({ id }) => id),
  );
  const places = pending.flatMap(({ capture }): SnapPlace[] => {
    const fields = draftFields(capture);
    const area = fields.placeCreation;
    if (!area || known.has(capture.id) || !writable.has(fields.locationId)) return [];
    return [
      {
        id: capture.id,
        locationId: fields.locationId,
        parentId: area.parentId,
        name: fields.name,
        description: area.description,
        kindKey: area.kindKey,
        icon: null,
        isUnplaced: false,
        sort: 0,
        createdAt: capture.takenAt,
        deleted: false,
      },
    ];
  });
  return places.length
    ? {
        ...cache,
        places: [...cache.places, ...places],
        pendingPlaceIds: places.map(({ id }) => id),
      }
    : cache;
}

export async function readInventory(
  connection: Connection,
  adapters: PlatformAdapters = capacitorAdapters,
): Promise<InventoryCache | undefined> {
  const raw = await adapters.outbox.cached(connection);
  if (!raw) return undefined;
  const cache = JSON.parse(raw) as InventoryCache | null;
  if (!cache) return undefined;
  return { ...cache, details: survivingDetails(cache.details, cache.things) };
}

export async function readInventoryRefresh(connection: Connection, adapters: PlatformAdapters) {
  const raw = await adapters.outbox.cached(connection, 'inventoryRefresh');
  if (!raw) return undefined;
  try {
    return JSON.parse(raw) as Pick<
      InventoryCache,
      'personal' | 'types' | 'typesHash' | 'tags' | 'tagsHash' | 'details'
    > | null;
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    // A complete server snapshot can rebuild a malformed advisory cache.
    return undefined;
  }
}

export function survivingDetails(
  details: InventoryCache['details'] | undefined,
  things: readonly SnapThing[],
): InventoryCache['details'] {
  const ids = thingsById(things);
  return Object.fromEntries(
    Object.entries(details ?? {})
      .filter(([id]) => ids.has(id))
      .map(([id, detail]) => [
        id,
        detail.attachments.every(isOfflineAttachment)
          ? detail
          : { ...detail, attachments: detail.attachments.filter(isOfflineAttachment) },
      ]),
  );
}

export function sameRecordDetail(previous: RecordDetail | undefined, detail: RecordDetail) {
  return (
    previous?.notes === detail.notes &&
    previous.attachments.length === detail.attachments.length &&
    previous.attachments.every(({ id, name, role }, index) => {
      const current = detail.attachments[index];
      return id === current?.id && name === current.name && role === current.role;
    })
  );
}

export async function loadInventory(
  connection: Connection,
  adapters: PlatformAdapters = capacitorAdapters,
  // From /me: undefined keeps the cached Personal setting, null clears it.
  personal?: InventoryCache['personal'] | null,
  publish = async (next: InventoryCache) => {
    await adapters.outbox.saveCache(connection, JSON.stringify(next));
    return next;
  },
  onLocations?: (visible: ReadonlySet<string>) => Promise<void>,
): Promise<InventoryCache> {
  const old = await readInventoryRefresh(connection, adapters);
  const places = new Map<string, SnapPlace>();
  const things = new Map<string, SnapThing>();
  const codes = new Map<string, SnapCode>();
  const legacyCodes = new Map<string, SnapLegacyCode>();
  const removedPlaces = new Set<string>();
  let types = old?.types ?? [];
  let tags = old?.tags ?? [];
  let typesHash = Array.isArray(old?.types) ? (old.typesHash ?? undefined) : undefined;
  let tagsHash = Array.isArray(old?.tags) ? (old.tagsHash ?? undefined) : undefined;
  let cursor: string | undefined;

  for (let round = 0; round < 200; round++) {
    const page: SnapshotPage = await adapters.transport.request(
      connection,
      `${capturePaths.syncSnapshot}${qs({ cursor, limit: 1000, typesHash, tagsHash })}`,
    );
    // The server can send just the hash when it matches the list we already have.
    if (page.types.items) {
      types = page.types.items;
      typesHash = page.types.hash;
    } else if (page.types.hash !== typesHash) {
      typesHash = undefined;
    }
    if (page.tags?.items) {
      tags = page.tags.items;
      tagsHash = page.tags.hash;
    } else if (page.tags?.hash !== tagsHash) {
      tagsHash = undefined;
    }
    const visible = new Set(page.locations.map((location) => location.id));
    await onLocations?.(visible);
    for (const place of page.changes.places) {
      if (place.deleted) {
        places.delete(place.id);
        removedPlaces.add(place.id);
      } else {
        places.set(place.id, place);
        removedPlaces.delete(place.id);
      }
    }
    for (const thing of page.changes.things) {
      if (thing.deleted) things.delete(thing.id);
      else things.set(thing.id, thing);
    }
    for (const code of page.changes.codes) codes.set(code.code, code);
    for (const code of page.changes.legacyCodes) {
      legacyCodes.set(legacyCodeKey(code), code);
    }
    for (const row of page.removed) {
      if (row.entityType === 'thing' && removedFromLocation(things.get(row.entityId), row))
        things.delete(row.entityId);
      if (
        row.entityType === 'place' &&
        (!places.has(row.entityId) || removedFromLocation(places.get(row.entityId), row))
      ) {
        places.delete(row.entityId);
        removedPlaces.add(row.entityId);
      }
      if (row.entityType === 'code' && removedFromLocation(codes.get(row.entityId), row))
        codes.delete(row.entityId);
      if (row.entityType === 'legacy_code') legacyCodes.delete(row.entityId);
      if (row.entityType === 'thing' || row.entityType === 'place') {
        const points = (code: SnapLegacyCode | SnapCode) =>
          removedFromLocation(code, row) &&
          (row.entityType === 'thing'
            ? code.thingId === row.entityId
            : code.placeId === row.entityId);
        for (const [key, code] of codes) {
          if (points(code)) codes.delete(key);
        }
        for (const [key, code] of legacyCodes) {
          if (points(code)) legacyCodes.delete(key);
        }
      }
    }

    if (page.complete) {
      const inScope = <T extends { locationId: string }>(items: Iterable<T>) =>
        [...items].filter((item) => visible.has(item.locationId));
      const scopedThings = inScope(things.values());
      const next = await publish({
        asOf: page.asOf,
        truncated: page.truncated === true,
        personal: (personal === undefined ? old?.personal : personal) ?? undefined,
        locations: page.locations,
        types,
        typesHash,
        tags,
        tagsHash,
        places: inScope(places.values()),
        things: scopedThings,
        codes: inScope(codes.values()),
        legacyCodes: inScope(legacyCodes.values()),
        details: survivingDetails(old?.details, scopedThings),
      });
      void refreshPlacePhotoCache(
        connection,
        adapters,
        ({ id, locationId }) =>
          visible.has(locationId) && !removedPlaces.has(id) && (next.truncated || places.has(id)),
        (id) => loadPlace(connection, id, adapters),
      ).catch(() => {});
      return next;
    }
    if (page.nextCursor === cursor) break;
    cursor = page.nextCursor;
  }
  throw new ApiError(500, 'internal', 'The inventory snapshot did not finish.');
}

export async function loadDetail(
  connection: Connection,
  id: string,
  adapters: PlatformAdapters = capacitorAdapters,
  signal?: AbortSignal,
): Promise<{
  thing: ThingView;
  attachments: AttachmentView[];
  locationPhotos: AttachmentView[];
}> {
  const [thing, media] = await Promise.all([
    adapters.transport.request<ThingView>(connection, inventoryPaths.thing(id)),
    (async () => {
      const requestPage = (cursor?: string) =>
        adapters.transport.request<Page<AttachmentView> & { locationPhotos?: AttachmentView[] }>(
          connection,
          `${inventoryPaths.thingAttachments(id)}${qs({ limit: 100, cursor, includeLocationPhotos: cursor ? undefined : true })}`,
        );
      const first = await requestPage();
      const attachments = new Map(first.items.map((item) => [item.id, item]));
      const seen = new Set<string>();
      let cursor = first.next_cursor;
      while (cursor) {
        signal?.throwIfAborted();
        if (seen.has(cursor)) throw new Error('Attachment pagination did not advance');
        seen.add(cursor);
        const page = await requestPage(cursor);
        for (const item of page.items) attachments.set(item.id, item);
        cursor = page.next_cursor;
      }
      return { attachments: [...attachments.values()], locationPhotos: first.locationPhotos ?? [] };
    })(),
  ]);
  return { thing, ...media };
}

export function loadPlace(
  connection: Connection,
  id: string,
  adapters: PlatformAdapters = capacitorAdapters,
): Promise<PlaceView> {
  return loadPlaceWithPhotoCache(connection, adapters, id, () =>
    adapters.transport.request(connection, inventoryPaths.place(id)),
  );
}

export async function createBox(
  connection: Connection,
  cache: InventoryCache,
  destination: Destination,
  name: string,
  adapters: PlatformAdapters = capacitorAdapters,
  selectedTypeId?: string,
  details?: Pick<CreateThingBody, 'model' | 'custom'>,
): Promise<ThingView> {
  const type = selectedTypeId
    ? cache.types.find((entry) => entry.id === selectedTypeId && entry.isContainer)
    : cache.types.find((entry) => entry.builtinKey === 'box_bin' && entry.isContainer);
  if (!type) throw new ApiError(400, 'validation', 'This SheepKeep has no Box type.');
  const view = await adapters.transport.request<ThingView>(connection, inventoryPaths.things, {
    method: 'POST',
    body: {
      id: newId(),
      typeId: type.id,
      name,
      locationId: destination.locationId,
      ...details,
      ...(destination.kind === 'box'
        ? { containerId: destination.id }
        : { placeId: destination.id }),
    },
  });
  void rememberDestination(connection, adapters, destination.id);
  return view;
}
