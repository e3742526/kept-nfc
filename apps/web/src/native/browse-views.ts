import {
  NATIVE_BROWSE_SURFACE,
  type NativeBrowseViewQuery,
  NativeBrowseViewQuerySchema,
  type SavedListQuery,
} from '@kept/shared';
import type { SavedView } from '@/api/inventory/types';
import { type BrowseFilters, browseDefaults } from './browse-filters';
import type { InventoryCache } from './inventory';

export const BROWSE_VIEWS_CACHE_KEY = 'nativeBrowseViews';

function idsForView(ids: string[]) {
  return [...new Set(ids.map((id) => id.toLowerCase()))].sort();
}

export function browseViewQuery(f: BrowseFilters): NativeBrowseViewQuery {
  const filters: NonNullable<NativeBrowseViewQuery['filters']> = {};
  if (f.rooms.length) filters.room = idsForView(f.rooms);
  if (f.bins.length) filters.bin = idsForView(f.bins);
  if (f.tags.length) filters.tag = idsForView(f.tags);
  if (f.types.length) filters.type = idsForView(f.types);
  if (f.brands.length) filters.brand = idsForView(f.brands);
  if (f.state !== 'all') filters.state = [f.state];
  if (!f.nested) filters.nested = ['direct'];
  if (f.inherit) filters.inherit = ['1'];
  if (f.untagged) filters.untagged = ['1'];
  if (f.groupMode === 'any') filters.match = ['any'];
  const q = f.q.trim();
  return {
    ...(q ? { q } : {}),
    ...(Object.keys(filters).length ? { filters } : {}),
    ...(f.categoryMode === 'all' ? { all: ['tag'] } : {}),
    sort: f.sort,
  };
}

export function restoreBrowseView(query: SavedListQuery, grid: boolean): BrowseFilters {
  const { q, filters, all, sort } = NativeBrowseViewQuerySchema.parse(query);
  return {
    ...browseDefaults,
    grid,
    q: q ?? '',
    rooms: filters?.room ?? [],
    bins: filters?.bin ?? [],
    tags: filters?.tag ?? [],
    types: filters?.type ?? [],
    brands: filters?.brand ?? [],
    state: filters?.state?.[0] ?? 'all',
    nested: !filters?.nested,
    inherit: !!filters?.inherit,
    untagged: !!filters?.untagged,
    groupMode: filters?.match?.[0] ?? 'all',
    categoryMode: all ? 'all' : 'any',
    sort,
  };
}

export function hasSnapshotFilters(f: BrowseFilters) {
  return f.rooms.length + f.bins.length + f.tags.length + f.types.length > 0;
}

export function browseViewAvailability(cache: InventoryCache, f: BrowseFilters, online: boolean) {
  const locations = new Set(cache.locations.map(({ id }) => id));
  const owners = new Set(cache.locations.map(({ ownerAccountId }) => ownerAccountId));
  if (
    f.rooms.some(
      (id) =>
        !cache.places.some((p) => p.id === id && !p.isUnplaced && locations.has(p.locationId)),
    ) ||
    f.bins.some(
      (id) =>
        !cache.things.some(
          (row) =>
            row.id === id &&
            row.isContainer &&
            row.reviewState !== 'draft' &&
            locations.has(row.locationId),
        ),
    ) ||
    f.tags.some((id) => !cache.tags?.some((tag) => tag.id === id && owners.has(tag.accountId))) ||
    f.types.some((id) => !cache.types.some((type) => type.id === id))
  )
    return 'unavailable';
  if (!online && (f.brands.length > 0 || f.sort === 'recorded' || f.sort === 'updated'))
    return 'connection';
}

export function isPersonalBrowseView(value: unknown): value is SavedView {
  if (!value || typeof value !== 'object') return false;
  const view = value as Partial<SavedView>;
  return (
    typeof view.id === 'string' &&
    typeof view.name === 'string' &&
    view.surface === NATIVE_BROWSE_SURFACE &&
    view.mine === true &&
    view.sharedLocationId === null &&
    typeof view.rowVersion === 'number' &&
    Number.isInteger(view.rowVersion) &&
    NativeBrowseViewQuerySchema.safeParse(view.query).success
  );
}
