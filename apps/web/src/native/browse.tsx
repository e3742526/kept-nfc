import { builtinType, type SnapThing } from '@kept/shared';
import { Plural, Trans, useLingui } from '@lingui/react/macro';
import { CornerDownLeft, Layers, ListChecks, MessageSquare, Package, Plus } from 'lucide-react';
import {
  type ComponentProps,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { isApiError } from '@/api/client';
import { inventoryPaths, qs } from '@/api/inventory/paths';
import type { Brand, Page, SavedView, ThingRow } from '@/api/inventory/types';
import { useErrorText } from '@/components/page';
import { PhotoImage } from '@/components/photo-image';
import { useTypeName } from '@/components/things/names';
import { Button } from '@/components/ui/button';
import { Select, SelectItem } from '@/components/ui/select';
import { TextField } from '@/components/ui/text-field';
import { sep } from '@/lib/format';
import { usePlatform } from './adapters';
import { AssistOffer } from './assist-offer';
import { ScreenHeader } from './back-button';
import type { Connection } from './bridge';
import { type BrowseFilters, browseDefaults, type Sort } from './browse-filters';
import type { useBrowsePins } from './browse-pins';
import { browseViewAvailability } from './browse-views';
import {
  type BulkDone,
  BulkEdit,
  BulkMove,
  SELECTION_MAX,
  type SelectedThing,
} from './bulk-actions';
import { CategoryEditor } from './category-editor';
import { type Destination, writableLocations } from './destination';
import {
  type InventoryCache,
  inventoryPath,
  inventorySearchTerm,
  localInventorySearch,
  placesById,
  previewUrl,
  thingsById,
} from './inventory';
import type { Target } from './labels';
import { isAuthRefusal, isRestoreEpochMismatch } from './outbox';
import { PhotoSearchActions, type VisualSearchIntent } from './photo-search-actions';
import { BrowsePlaces } from './rooms';
import { SavedBrowseViews } from './saved-browse-views';

export { browseDefaults } from './browse-filters';

const PAGE_SIZE = 40;

type Option = { id: string; name: string };
type BrowsePage = Page<ThingRow> & { total?: number; categoryInheritedIds?: string[] };
function ancestry(cache: InventoryCache, thing: SnapThing) {
  const bins: SnapThing[] = [];
  const chain = new Set<string>();
  const containers = thingsById(cache.things);
  const places = placesById(cache.places);
  let found = thing;
  while (found.containerId && !chain.has(found.containerId)) {
    const parent = containers.get(found.containerId);
    if (!parent) break;
    chain.add(parent.id);
    bins.push(parent);
    found = parent;
  }
  const rooms: string[] = [];
  for (let id = found.placeId; id && !rooms.includes(id); ) {
    rooms.push(id);
    id = places.get(id)?.parentId ?? null;
  }
  return { rooms, bins };
}

function matchTags(ids: string[], selected: string[], all: boolean) {
  return all ? selected.every((id) => ids.includes(id)) : selected.some((id) => ids.includes(id));
}

export function cachedBrowse(cache: InventoryCache, f: BrowseFilters) {
  const search = inventorySearchTerm(f.q);
  const textMatches = search
    ? new Set(localInventorySearch(cache, search, Infinity).map(({ id }) => id))
    : null;
  const needsAncestry =
    (f.nested && (f.rooms.length > 0 || f.bins.length > 0)) || (f.inherit && f.tags.length > 0);
  const unplaced =
    f.state === 'unplaced'
      ? new Set(cache.places.filter((place) => place.isUnplaced).map(({ id }) => id))
      : undefined;
  const filtered = cache.things.filter((thing) => {
    if (thing.reviewState === 'draft' || (f.mode === 'bins' && !thing.isContainer)) return false;
    const parents = needsAncestry ? ancestry(cache, thing) : undefined;
    const matches: boolean[] = [];
    if (f.rooms.length)
      matches.push(
        f.rooms.some((id) => (f.nested ? parents?.rooms.includes(id) : thing.placeId === id)),
      );
    if (f.bins.length)
      matches.push(
        f.bins.some((id) =>
          f.nested ? parents?.bins.some((box) => box.id === id) : thing.containerId === id,
        ),
      );
    if (f.types.length) matches.push(!!thing.typeId && f.types.includes(thing.typeId));
    const has = (row: SnapThing) => matchTags(row.tagIds ?? [], f.tags, f.categoryMode === 'all');
    if (f.tags.length || f.untagged) {
      matches.push(
        (f.untagged && !thing.tagIds?.length) ||
          (f.tags.length > 0 && (has(thing) || (f.inherit && parents?.bins.some(has) === true))),
      );
    }
    if (f.state !== 'all')
      matches.push(
        f.state === 'unplaced'
          ? thing.placeId !== null && unplaced?.has(thing.placeId) === true
          : f.state === 'uncertain'
            ? thing.locationUncertain
            : thing.lifecycle === 'archived',
      );
    if (textMatches) matches.push(textMatches.has(thing.id));
    return (
      !matches.length || (f.groupMode === 'all' ? matches.every(Boolean) : matches.some(Boolean))
    );
  });
  if (f.sort === 'location')
    return filtered
      .map((thing) => ({ thing, path: inventoryPath(cache, thing).join(' › ') }))
      .sort((a, b) => a.path.localeCompare(b.path))
      .map(({ thing }) => thing);
  if (f.sort === 'lastSeen')
    return filtered.sort((a, b) => (b.lastSeenAt ?? '').localeCompare(a.lastSeenAt ?? ''));
  return filtered.sort((a, b) => (a.name ?? '').localeCompare(b.name ?? ''));
}

function MultiFilter({
  label,
  options,
  selected,
  update,
}: {
  label: string;
  options: Option[];
  selected: string[];
  update: (ids: string[]) => void;
}) {
  if (!options.length) return null;
  return (
    <Select
      label={label}
      selectionMode="multiple"
      items={options}
      value={selected}
      onChange={(keys) => update(keys.map(String))}
    >
      {(item) => (
        <SelectItem id={item.id} textValue={item.name}>
          <bdi>{item.name}</bdi>
        </SelectItem>
      )}
    </Select>
  );
}

export function Browse({
  connection,
  online,
  cache,
  inventoryRevision,
  filters: f,
  onFilters,
  cachedPage,
  onCachedPage,
  onBack,
  onOpen,
  onCreateContainer,
  onReportMissing,
  onAddToBox,
  onPhotoSearch,
  embedded = false,
  itemsOnly = false,
  savedViews = false,
  locationId,
  onAssistant,
  onAskAssistant,
  onAuthError,
  onCheckInventory,
  onInventoryChanged,
}: {
  connection: Connection;
  online: boolean;
  cache: InventoryCache;
  inventoryRevision?: number;
  filters: BrowseFilters;
  onFilters?: (next: BrowseFilters, fromSavedView?: boolean) => void;
  cachedPage: number;
  onCachedPage: (page: number) => void;
  onBack?: () => void;
  onOpen: (target: Target) => void;
  onCreateContainer?: () => void;
  onReportMissing?: () => void;
  onAddToBox?: (destination: Destination) => void;
  onPhotoSearch?: (mode: VisualSearchIntent['mode']) => void;
  embedded?: boolean;
  itemsOnly?: boolean;
  savedViews?: boolean;
  locationId?: string;
  onAssistant?: () => void;
  /** Asks the assistant with these words; absent when it can't answer now. */
  onAskAssistant?: (question: string) => void;
  onAuthError: (reason: 'expired' | 'restored') => void;
  onCheckInventory?: () => Promise<void>;
  onInventoryChanged: () => void;
}) {
  const { t } = useLingui();
  const typeName = useTypeName();
  const listId = useId();
  const { transport } = usePlatform();
  const errorText = useErrorText();
  const [page, setPage] = useState<BrowsePage>();
  const [error, setError] = useState<unknown>();
  const [revision, setRevision] = useState(0);
  const [activeView, setActiveView] = useState<SavedView>();
  const [guardSavedFilters, setGuardSavedFilters] = useState(false);
  const [checkedBrands, setCheckedBrands] = useState<{
    key: string;
    items: Brand[];
    issue?: 'unavailable' | 'connection';
  }>();
  const [controls, setControls] = useState<'filters' | 'sort'>();
  const advanced = controls === 'filters';
  const [brandRegistry, setBrandRegistry] = useState<{ accountId: string; items: Brand[] }>();
  const [account, setAccount] = useState('');
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<SelectedThing[]>([]);
  const [action, setAction] = useState<'move' | 'edit'>();
  const [done, setDone] = useState<BulkDone & { action: 'move' | 'edit' }>();
  const [undoing, setUndoing] = useState(false);
  const [undoError, setUndoError] = useState<unknown>();
  const listScroll = useRef(0);
  const resultsStatus = useRef<HTMLParagraphElement>(null);
  const queryRevision = useRef(0);
  const rooms = useMemo(() => cache.places.filter((p) => !p.isUnplaced), [cache.places]);
  const boxes = useMemo(
    () =>
      cache.things
        .filter((thing) => thing.isContainer && thing.name)
        .map((box) => ({ id: box.id, name: box.name ?? '' })),
    [cache.things],
  );
  const accounts = [
    ...new Map(
      cache.locations.filter((l) => l.ownerAccountId).map((l) => [l.ownerAccountId, l]),
    ).values(),
  ];
  const owner = accounts.find((l) => l.ownerAccountId === account) ?? accounts[0];
  const tagOptions = cache.tags ?? [];
  const accountId = owner?.ownerAccountId;
  // A selection belongs to one sign-in, account and set of writable locations.
  const scope = JSON.stringify([
    connection.id,
    accountId,
    writableLocations(cache)
      .map(({ id }) => id)
      .sort(),
  ]);
  const [selectionScope, setSelectionScope] = useState(scope);
  if (scope !== selectionScope) {
    setSelectionScope(scope);
    setSelected([]);
    setAction(undefined);
    setDone(undefined);
  }
  // The action takes the list's place: start it at the top, and come back to the same row.
  useLayoutEffect(() => {
    if (action) window.scrollTo?.({ top: 0 });
    else if (listScroll.current) {
      window.scrollTo?.({ top: listScroll.current });
      listScroll.current = 0;
    }
  }, [action]);
  const brands = brandRegistry && brandRegistry.accountId === accountId ? brandRegistry.items : [];
  const needsBrands = advanced || f.brands.length > 0;
  useEffect(() => {
    if (!accountId || !needsBrands || !online) return;
    let active = true;
    void transport
      .request<Page<Brand>>(
        connection,
        inventoryPaths.accountRegistry(accountId, 'brands') + qs({ limit: 80 }),
      )
      .then((result) => {
        if (active) setBrandRegistry({ accountId, items: result.items });
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [accountId, needsBrands, online, connection, transport]);
  const query = qs({
    count: 1,
    limit: PAGE_SIZE,
    q: inventorySearchTerm(f.q),
    locationId,
    roomId: f.rooms,
    binId: f.bins,
    tagId: f.tags,
    typeId: f.types,
    brandId: f.brands,
    all: f.categoryMode === 'all' ? 'tagId' : undefined,
    match: f.groupMode === 'any' ? 'any' : undefined,
    nested: f.nested ? 1 : undefined,
    categoryContents: f.inherit ? 1 : undefined,
    uncategorized: f.untagged ? 1 : undefined,
    unplaced: f.state === 'unplaced' ? 1 : undefined,
    state: f.state === 'uncertain' || f.state === 'archived' ? f.state : undefined,
    container: f.mode === 'bins' ? 1 : undefined,
    sort: f.sort,
  });
  const update = (patch: Partial<BrowseFilters>) => {
    onCachedPage(1);
    onFilters?.({ ...f, ...patch });
  };
  const locationIds = cache.locations
    .map(({ id }) => id)
    .sort()
    .join(',');
  const snapshotIssue = guardSavedFilters ? browseViewAvailability(cache, f, online) : undefined;
  const brandIds = guardSavedFilters ? f.brands.join(',') : '';
  const brandCheckKey = JSON.stringify([brandIds, locationIds, revision, inventoryRevision]);
  const brandCheck = checkedBrands?.key === brandCheckKey ? checkedBrands : undefined;
  useEffect(() => {
    if (!online || !brandIds || snapshotIssue) return;
    let current = true;
    void Promise.all(
      brandIds
        .split(',')
        .map((id) =>
          transport.request<Brand>(connection, inventoryPaths.registryItem('brands', id)),
        ),
    ).then(
      (items) => {
        if (current) setCheckedBrands({ key: brandCheckKey, items });
      },
      (failure: unknown) => {
        if (!current) return;
        if (isAuthRefusal(failure)) onAuthError('expired');
        else if (isRestoreEpochMismatch(failure)) onAuthError('restored');
        const issue =
          isApiError(failure) && (failure.status === 403 || failure.status === 404)
            ? 'unavailable'
            : 'connection';
        setCheckedBrands({ key: brandCheckKey, items: [], issue });
      },
    );
    return () => {
      current = false;
    };
  }, [brandCheckKey, brandIds, connection, onAuthError, online, snapshotIssue, transport]);
  const checkingBrands = online && !!brandIds && !brandCheck;
  const queryBlocked = snapshotIssue ?? (checkingBrands ? 'checking' : brandCheck?.issue);
  // biome-ignore lint/correctness/useExhaustiveDependencies: refresh after writes or when inventory access changes.
  useEffect(() => {
    queryRevision.current++;
    setPage(undefined);
    setError(undefined);
    if (!online || queryBlocked) return;
    let active = true;
    const timer = window.setTimeout(() => {
      void transport
        .request<BrowsePage>(connection, inventoryPaths.things + query)
        .then((result) => {
          if (active) setPage(result);
        })
        .catch((failed: unknown) => {
          if (active) setError(failed);
        });
    }, 150);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [
    online,
    transport,
    connection,
    query,
    revision,
    inventoryRevision,
    locationIds,
    queryBlocked,
  ]);
  useEffect(() => {
    if (isAuthRefusal(error)) onAuthError('expired');
    else if (isRestoreEpochMismatch(error)) onAuthError('restored');
  }, [error, onAuthError]);
  const useCache = !online || !!error || (!!page && page.total === undefined);
  const resultsBlocked =
    queryBlocked ??
    (guardSavedFilters && useCache ? browseViewAvailability(cache, f, false) : undefined);
  const displayedSort =
    useCache && !guardSavedFilters && (f.sort === 'recorded' || f.sort === 'updated')
      ? 'name'
      : f.sort;
  const needsOnlineFilter = useCache && f.brands.length > 0;
  const cachedMatches = useMemo(
    () =>
      useCache && !needsOnlineFilter && !resultsBlocked
        ? cachedBrowse(cache, f).filter(
            (row) =>
              (!locationId || row.locationId === locationId) && (!itemsOnly || !row.isContainer),
          )
        : [],
    [cache, f, itemsOnly, locationId, needsOnlineFilter, resultsBlocked, useCache],
  );
  const pages = Math.max(1, Math.ceil(cachedMatches.length / PAGE_SIZE));
  const currentPage = Math.min(cachedPage, pages);
  const cachedPageText = (page: number) => t`Page ${page} of ${pages}`;
  const pageStart = (currentPage - 1) * PAGE_SIZE;
  const allTags = f.categoryMode === 'all';
  const matchingBins = useMemo(() => {
    const ids = new Set<string>();
    if (useCache && f.inherit && f.tags.length > 0) {
      for (const box of cache.things) {
        if (box.isContainer && matchTags(box.tagIds ?? [], f.tags, allTags)) ids.add(box.id);
      }
    }
    return ids;
  }, [allTags, cache.things, f.inherit, f.tags, useCache]);
  const cachedRows = useMemo(
    () =>
      cachedMatches.slice(pageStart, pageStart + PAGE_SIZE).map((thing) => {
        const tags = cache.tags?.filter(({ id }) => thing.tagIds?.includes(id)) ?? [];
        return {
          id: thing.id,
          typeId: thing.typeId,
          name: thing.name,
          locationId: thing.locationId,
          shortCode: thing.shortCode,
          path: inventoryPath(cache, thing).join(' › '),
          thumb: undefined,
          thumbnailRotation: undefined,
          tags,
          categoryInherited:
            matchingBins.size > 0 &&
            !matchTags(
              tags.map(({ id }) => id),
              f.tags,
              allTags,
            ) &&
            ancestry(cache, thing).bins.some(({ id }) => matchingBins.has(id)),
        };
      }),
    [allTags, cache, cachedMatches, f.tags, matchingBins, pageStart],
  );
  const rows = resultsBlocked
    ? []
    : useCache
      ? cachedRows
      : (page?.items
          .filter(
            (thing) =>
              cache.locations.some(({ id }) => id === thing.locationId) &&
              (!itemsOnly || (!thing.isContainer && !thing.derivedState.includes('draft'))),
          )
          .map((thing) => ({
            id: thing.id,
            typeId: thing.type?.id,
            name: thing.name,
            locationId: thing.locationId,
            shortCode: thing.shortCode,
            path: [
              cache.locations.find((l) => l.id === thing.locationId)?.name,
              ...thing.path.map((p) => p.name),
            ]
              .filter(Boolean)
              .join(' › '),
            thumb: previewUrl(thing.thumbUrl, connection.origin),
            thumbnailRotation: thing.thumbnailRotation,
            tags: thing.tags,
            categoryInherited: page.categoryInheritedIds?.includes(thing.id),
          })) ?? []);
  const directContents = useMemo(() => {
    if (f.mode !== 'bins' || cache.truncated) return undefined;
    const counts = new Map<string, number>();
    for (const item of cache.things) {
      if (item.containerId !== null && item.reviewState === 'confirmed')
        counts.set(item.containerId, (counts.get(item.containerId) ?? 0) + 1);
    }
    return counts;
  }, [cache.things, cache.truncated, f.mode]);
  const cachedThings = directContents && thingsById(cache.things);
  // The server's unfiltered total includes containers and drafts. Count visible items once
  // we've read the last page, even if a page in the middle had no displayable rows.
  const liveCount = itemsOnly ? (page && !page.next_cursor ? rows.length : undefined) : page?.total;
  const count =
    needsOnlineFilter || resultsBlocked ? undefined : useCache ? cachedMatches.length : liveCount;
  const navigateCachedPage = (nextPage: number) => {
    onCachedPage(nextPage);
    resultsStatus.current?.focus();
  };
  const options = [
    { id: 'all', name: t`All` },
    { id: 'unplaced', name: t`Unplaced` },
    { id: 'uncertain', name: t`Missing` },
    { id: 'archived', name: t`Archived` },
  ];
  const applied = (
    [
      ['rooms', rooms, t`Place`],
      ['bins', boxes, t`Container`],
      ['tags', tagOptions, t`Category`],
      ['types', cache.types, t`Type`],
      ['brands', [...brands, ...(brandCheck?.items ?? [])], t`Brand`],
    ] as const
  ).flatMap(([group, items, label]) =>
    f[group].map((id) => ({
      key: group + id,
      name: items.find((item) => item.id === id)?.name ?? label,
      remove: () => update({ [group]: f[group].filter((key) => key !== id) }),
    })),
  );
  const modifiers = [
    [f.untagged, 'untagged', t`Uncategorized`, { untagged: false }],
    [
      f.state !== 'all',
      'state',
      options.find((item) => item.id === f.state)?.name ?? '',
      { state: 'all' },
    ],
    [!f.nested, 'nested', t`Direct contents only`, { nested: true }],
    [f.inherit, 'inherit', t`Include contents of matching bins`, { inherit: false }],
    [
      f.categoryMode === 'all',
      'categoryMode',
      t`Require all selected categories`,
      { categoryMode: 'any' },
    ],
    [f.groupMode === 'any', 'groupMode', t`Match any filter group`, { groupMode: 'all' }],
  ] as const;
  for (const [active, key, name, patch] of modifiers) {
    if (active) applied.push({ key, name, remove: () => update(patch) });
  }
  const missingItems = f.state === 'uncertain' && f.mode === 'all';
  const canWrite = writableLocations(cache).length > 0;
  // While the list is loading, nothing is known to be missing from it.
  const listed = useCache || page ? new Set(rows.map(({ id }) => id)) : undefined;
  const hidden = new Set(
    listed ? selected.filter(({ id }) => !listed.has(id)).map(({ id }) => id) : [],
  );
  const writable = (locationId: string) =>
    writableLocations(cache).some((l) => l.id === locationId && l.ownerAccountId === accountId);
  const selectedCount = selected.length;
  const hiddenCount = hidden.size;
  const stopSelecting = () => {
    setSelecting(false);
    setSelected([]);
  };
  const changed = () => {
    setRevision((value) => value + 1);
    onInventoryChanged();
  };
  const deselectHidden = () => {
    const left = selected.filter(({ id }) => !hidden.has(id));
    setSelected(left);
    if (!left.length) setAction(undefined);
  };
  const openAction = (next: 'move' | 'edit') => {
    listScroll.current = window.scrollY;
    setUndoError(undefined);
    setAction(next);
  };
  async function undo(events: string[]) {
    if (undoing) return;
    setUndoing(true);
    setUndoError(undefined);
    try {
      await transport.request(connection, inventoryPaths.undoTogether, {
        method: 'POST',
        body: { eventIds: events },
      });
      setDone(undefined);
      changed();
    } catch (failed) {
      if (isAuthRefusal(failed)) onAuthError('expired');
      else if (isRestoreEpochMismatch(failed)) onAuthError('restored');
      else setUndoError(failed);
    } finally {
      setUndoing(false);
    }
  }
  if (action && selected.length > 0) {
    const shared = {
      connection,
      online,
      cache,
      selected,
      hidden,
      onDeselectHidden: deselectHidden,
      onClose: () => setAction(undefined),
      onAuthError,
    };
    return action === 'move' ? (
      <BulkMove
        {...shared}
        onMoved={(result) => {
          setDone({ ...result, action });
          setAction(undefined);
          stopSelecting();
          changed();
        }}
      />
    ) : (
      accountId && (
        <BulkEdit
          {...shared}
          accountId={accountId}
          onSaved={(doneIds, total) => {
            const left = selected.filter(({ id }) => !doneIds.includes(id));
            if (total.count) setDone({ ...total, action });
            setSelected(left);
            if (!left.length) {
              setAction(undefined);
              setSelecting(false);
            }
            changed();
          }}
        />
      )
    );
  }
  return (
    <section className="grid gap-3">
      {!embedded && onBack && (
        <ScreenHeader
          title={
            missingItems ? (
              <Trans>Missing items</Trans>
            ) : f.mode === 'bins' ? (
              <Trans>Containers</Trans>
            ) : f.mode === 'categories' ? (
              <Trans>Categories</Trans>
            ) : (
              <Trans>All items</Trans>
            )
          }
          onBack={onBack}
          trailing={
            f.mode === 'bins' && onCreateContainer ? (
              <Button
                variant="secondary"
                size="small"
                className="min-h-11 min-w-11"
                aria-label={t`New container`}
                isDisabled={!online}
                onPress={onCreateContainer}
              >
                <Plus size={16} aria-hidden />
                <span className="hidden min-[360px]:inline">
                  <Trans>New container</Trans>
                </span>
              </Button>
            ) : undefined
          }
        />
      )}
      {missingItems && onReportMissing && (
        <Button className="justify-self-start" onPress={onReportMissing}>
          <Plus size={16} aria-hidden />
          <Trans>Report missing item</Trans>
        </Button>
      )}
      {!embedded && (
        <div className="kept-search-line">
          <TextField
            className="kept-search-field"
            label={t`Search`}
            value={f.q}
            onChange={(q) => update({ q })}
            inputProps={{
              maxLength: 200,
              enterKeyHint: 'search',
              autoCapitalize: 'none',
              autoCorrect: 'off',
              onKeyDown: (event) => {
                if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  event.currentTarget.blur();
                }
              },
            }}
          />
          <Button
            variant="secondary"
            className="kept-search-action"
            aria-label={t`Search now`}
            onPress={() => (document.activeElement as HTMLElement | null)?.blur()}
          >
            <CornerDownLeft size={18} className="rtl:-scale-x-100" aria-hidden />
          </Button>
          <Button
            variant="secondary"
            className="kept-search-action"
            aria-label={t`Ask the assistant`}
            onPress={onAssistant}
          >
            <MessageSquare size={18} aria-hidden />
          </Button>
        </div>
      )}
      {savedViews && (
        <SavedBrowseViews
          connection={connection}
          online={online}
          cache={cache}
          filters={f}
          active={activeView}
          onActivate={(view, next) => {
            setActiveView(view);
            setGuardSavedFilters(true);
            setPage(undefined);
            setError(undefined);
            setRevision((value) => value + 1);
            onCachedPage(1);
            onFilters?.(next, true);
          }}
          onActiveChange={(view) => {
            setActiveView(view);
            if (view) setGuardSavedFilters(true);
          }}
          onCheckInventory={onCheckInventory}
          onAuthError={onAuthError}
        />
      )}
      {onPhotoSearch && <PhotoSearchActions online={online} onOpen={onPhotoSearch} />}
      {!embedded && (
        <div className="flex flex-wrap gap-2">
          <Button
            variant="secondary"
            aria-expanded={advanced}
            onPress={() => setControls(advanced ? undefined : 'filters')}
          >
            <Trans>Filters</Trans>
          </Button>
          <Button
            variant="secondary"
            aria-expanded={controls === 'sort'}
            onPress={() => setControls(controls === 'sort' ? undefined : 'sort')}
          >
            <Trans>Sort</Trans>
          </Button>
          <Button
            variant="secondary"
            aria-pressed={f.grid}
            onPress={() => onFilters?.({ ...f, grid: !f.grid })}
          >
            <Trans>Grid</Trans>
          </Button>
          {canWrite && (
            <Button
              variant="secondary"
              aria-pressed={selecting}
              isDisabled={!online && !selecting}
              onPress={() => {
                if (selecting) stopSelecting();
                else {
                  setDone(undefined);
                  setSelecting(true);
                }
              }}
            >
              <ListChecks size={16} aria-hidden />
              <Trans>Select</Trans>
            </Button>
          )}
        </div>
      )}
      {controls === 'sort' && (
        <Select
          label={t`Sort`}
          className="w-fit min-w-48 max-w-full"
          items={[
            { id: 'recorded', name: t`Date added` },
            { id: 'name', name: t`Alphabetical` },
            { id: 'updated', name: t`Date modified` },
            { id: 'location', name: t`Recorded location` },
            { id: 'lastSeen', name: t`Last recorded activity` },
          ]}
          disabledKeys={useCache ? ['recorded', 'updated'] : []}
          selectedKey={displayedSort}
          onSelectionChange={(key) => {
            if (key !== null) update({ sort: key as Sort });
          }}
        >
          {(item) => (
            <SelectItem id={item.id} textValue={item.name}>
              {item.name}
            </SelectItem>
          )}
        </Select>
      )}
      {advanced && (
        <div className="kept-card">
          <MultiFilter
            label={t`Rooms`}
            options={rooms}
            selected={f.rooms}
            update={(rooms) => update({ rooms })}
          />
          <MultiFilter
            label={t`Containers`}
            options={boxes}
            selected={f.bins}
            update={(bins) => update({ bins })}
          />
          <MultiFilter
            label={t`Categories`}
            options={tagOptions}
            selected={f.tags}
            update={(tags) => update({ tags })}
          />
          <MultiFilter
            label={t`Type`}
            options={cache.types}
            selected={f.types}
            update={(types) => update({ types })}
          />
          <MultiFilter
            label={t`Brand`}
            options={brands}
            selected={f.brands}
            update={(brands) => update({ brands })}
          />
          <Select
            label={t`Status`}
            items={options}
            selectedKey={f.state}
            onSelectionChange={(key) => update({ state: key as BrowseFilters['state'] })}
          >
            {(item) => <SelectItem id={item.id}>{item.name}</SelectItem>}
          </Select>
          <Button
            variant="secondary"
            aria-pressed={f.nested}
            onPress={() => update({ nested: !f.nested })}
          >
            <Trans>Include nested contents</Trans>
          </Button>
          <Button
            variant="secondary"
            aria-pressed={f.inherit}
            onPress={() => update({ inherit: !f.inherit })}
          >
            <Trans>Include contents of matching bins</Trans>
          </Button>
          <Button
            variant="secondary"
            aria-pressed={f.untagged}
            onPress={() => update({ untagged: !f.untagged })}
          >
            <Trans>Uncategorized</Trans>
          </Button>
          <Button
            variant="secondary"
            aria-pressed={f.categoryMode === 'all'}
            onPress={() => update({ categoryMode: f.categoryMode === 'all' ? 'any' : 'all' })}
          >
            <Trans>Require all selected categories</Trans>
          </Button>
          <Button
            variant="secondary"
            aria-pressed={f.groupMode === 'any'}
            onPress={() => update({ groupMode: f.groupMode === 'any' ? 'all' : 'any' })}
          >
            <Trans>Match any filter group</Trans>
          </Button>
        </div>
      )}
      {!embedded && applied.length > 0 && (
        <fieldset aria-label={t`Applied filters`} className="flex flex-wrap gap-1">
          {applied.map(({ key, name, remove }) => (
            <Button
              key={key}
              size="small"
              variant="secondary"
              className="min-w-0 max-w-full wrap-anywhere"
              aria-label={t`Remove filter: ${name}`}
              onPress={remove}
            >
              <bdi>{name}</bdi>
              <span aria-hidden>×</span>
            </Button>
          ))}
          <Button
            size="small"
            variant="ghost"
            onPress={() => update({ ...browseDefaults, mode: f.mode, grid: f.grid, sort: f.sort })}
          >
            <Trans>Clear all</Trans>
          </Button>
        </fieldset>
      )}
      {f.mode === 'categories' && (
        <Button
          variant="secondary"
          aria-pressed={f.untagged}
          onPress={() =>
            update({ tags: [], untagged: !f.untagged, inherit: false, groupMode: 'all' })
          }
        >
          <Trans>Uncategorized</Trans>
        </Button>
      )}
      {(f.mode === 'categories' || selecting) && owner?.ownerAccountId && (
        <>
          {accounts.length > 1 && (
            <Select
              label={t`Account`}
              items={accounts.map(({ id, ownerAccountId }) => ({
                id,
                name: cache.locations
                  .filter((l) => l.ownerAccountId === ownerAccountId)
                  .map((l) => l.name)
                  .join(', '),
              }))}
              selectedKey={owner.id}
              onSelectionChange={(key) => {
                setAccount(accounts.find((l) => l.id === key)?.ownerAccountId ?? '');
                update({ brands: [] });
              }}
            >
              {(item) => <SelectItem id={item.id}>{item.name}</SelectItem>}
            </Select>
          )}
          {f.mode === 'categories' && (
            <CategoryEditor
              key={owner.ownerAccountId}
              connection={connection}
              online={online}
              accountId={owner.ownerAccountId}
              cached={tagOptions.filter((tag) => tag.accountId === owner.ownerAccountId)}
              manage={owner.role === 'owner' || owner.role === 'admin'}
              onPick={(tag) =>
                update({ tags: [tag.id], untagged: false, inherit: false, groupMode: 'all' })
              }
              onChange={changed}
            />
          )}
        </>
      )}
      {selecting && rows.some(({ locationId }) => !writable(locationId)) && (
        <p className="m-0 text-small text-ink-2">
          <Trans>
            Items you can only view, or that belong to another account, can't be selected.
          </Trans>
        </p>
      )}
      {useCache && (
        <p className="m-0 text-small text-ink-2">
          <span>
            <Trans>Showing cached inventory</Trans>
          </span>{' '}
          {!embedded && <Trans>Date sorting needs a connection.</Trans>}
          {!embedded && !online && canWrite && (
            <>
              {' '}
              <Trans>Moving and editing several items needs a connection.</Trans>
            </>
          )}
          {cache.truncated && (
            <>
              {' '}
              <Trans>Some items are missing from this device.</Trans>
            </>
          )}
        </p>
      )}
      {resultsBlocked && (
        <p role="status" className="m-0 text-small text-ink-2">
          {resultsBlocked === 'unavailable' ? (
            <Trans>
              Some saved filters are unavailable. Remove them to see results with the remaining
              filters.
            </Trans>
          ) : resultsBlocked === 'connection' ? (
            <Trans>
              This view needs a connection to show results with these filters or this sort.
            </Trans>
          ) : (
            <Trans>Checking saved filters…</Trans>
          )}
        </p>
      )}
      {needsOnlineFilter && !resultsBlocked && (
        <p>
          <Trans>Needs a connection</Trans>
        </p>
      )}
      {itemsOnly && !useCache && !page && (
        <p role="status" className="m-0 text-small">
          <Trans>Loading contents…</Trans>
        </p>
      )}
      {count !== undefined && (
        <p ref={resultsStatus} role="status" tabIndex={-1} className="m-0 text-small text-ink-2">
          {t`Matches`} {count}
          {pages > 1 && (
            <>
              {sep()}
              {cachedPageText(currentPage)}
            </>
          )}
        </p>
      )}
      {count === 0 && (
        <p>
          <Trans>No matching items</Trans>
        </p>
      )}
      {count === 0 && f.q.trim() && onAskAssistant ? (
        <AssistOffer onAsk={() => onAskAssistant(f.q.trim())} />
      ) : null}
      {error && online ? <p role="alert">{errorText(error)}</p> : null}
      {rows.length > 0 && (
        <ul className={f.grid ? 'grid grid-cols-2 gap-2' : 'grid gap-2'}>
          {rows.map((row) => {
            const contents = cachedThings?.has(row.id)
              ? (directContents?.get(row.id) ?? 0)
              : undefined;
            const checked = selected.some(({ id }) => id === row.id);
            const selectable =
              online && writable(row.locationId) && (checked || selected.length < SELECTION_MAX);
            const name = row.name ?? t`Untitled`;
            const pathId = `${listId}-path-${row.id}`;
            const boxType = cache.types.find(
              (type) =>
                type.id === row.typeId && builtinType(type.builtinKey ?? '')?.parent === 'box_bin',
            );
            const content = (
              <>
                {row.thumb ? (
                  <PhotoImage
                    src={row.thumb}
                    rotation={row.thumbnailRotation}
                    className={f.grid ? 'aspect-square w-full rounded-lg' : 'kept-thumb'}
                  />
                ) : (
                  <Package size={20} aria-hidden />
                )}
                <span className="kept-row-body text-start">
                  <bdi>{name}</bdi>
                  {f.mode === 'bins' && boxType && (
                    <span className="text-small">
                      {typeName({
                        ...boxType,
                        name: boxType.name === boxType.builtinKey ? null : boxType.name,
                      })}
                    </span>
                  )}
                  <span id={pathId} className="text-small">
                    <bdi>{row.path}</bdi>
                  </span>
                  {row.tags.length > 0 && (
                    <span className="flex flex-wrap gap-1">
                      {row.tags.map((tag) => (
                        <bdi key={tag.id} className="rounded-md bg-sunken px-2 py-0.5 text-small">
                          {tag.name}
                        </bdi>
                      ))}
                    </span>
                  )}
                  {row.shortCode && <bdi className="text-small">{row.shortCode}</bdi>}
                  {contents !== undefined && (
                    <span className="text-small">
                      <Trans>Contents</Trans> {contents}
                    </span>
                  )}
                  {row.categoryInherited && (
                    <span className="text-small">
                      <Trans>Inside a matching container</Trans>
                    </span>
                  )}
                </span>
              </>
            );
            return (
              <li key={row.id} className="min-w-0">
                <div className="relative flex h-full min-w-0 items-stretch rounded-lg border border-line bg-surface">
                  {selecting ? (
                    <label
                      className={`flex min-h-11 min-w-0 flex-1 gap-3 p-2 ${
                        f.grid ? 'flex-col items-start' : 'items-center px-3'
                      } ${selectable ? 'cursor-pointer' : 'opacity-60'}`}
                    >
                      <input
                        className={`size-5 shrink-0 ${f.grid ? 'absolute end-3 top-3 z-10' : ''}`}
                        type="checkbox"
                        aria-label={t`Select ${name}`}
                        aria-describedby={pathId}
                        checked={checked}
                        disabled={!selectable}
                        onChange={() =>
                          setSelected((prior) =>
                            checked
                              ? prior.filter(({ id }) => id !== row.id)
                              : [
                                  ...prior,
                                  { id: row.id, locationId: row.locationId, name, path: row.path },
                                ],
                          )
                        }
                      />
                      {content}
                    </label>
                  ) : (
                    <Button
                      className={
                        f.grid
                          ? 'min-w-0 flex-1 flex-col items-start p-2'
                          : 'kept-phone-row min-w-0 flex-1'
                      }
                      variant="ghost"
                      onPress={() =>
                        onOpen({ id: row.id, locationId: row.locationId, kind: 'thing' })
                      }
                    >
                      {content}
                    </Button>
                  )}
                  {f.mode === 'bins' &&
                    onAddToBox &&
                    !selecting &&
                    cache.locations.some(
                      (location) => location.id === row.locationId && location.role !== 'viewer',
                    ) && (
                      <Button
                        variant="ghost"
                        aria-label={t`Add to ${name}`}
                        onPress={() =>
                          onAddToBox({
                            id: row.id,
                            locationId: row.locationId,
                            name,
                            kind: 'box',
                            path: [row.path, name].filter(Boolean).join(' › '),
                          })
                        }
                      >
                        <Plus size={20} aria-hidden />
                      </Button>
                    )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {pages > 1 && (
        <div className="flex justify-between gap-2">
          <Button
            variant="secondary"
            isDisabled={currentPage === 1}
            onPress={() => navigateCachedPage(currentPage - 1)}
          >
            <Trans>Previous</Trans>
          </Button>
          <Button
            variant="secondary"
            isDisabled={currentPage === pages}
            onPress={() => navigateCachedPage(currentPage + 1)}
          >
            <Trans>Next</Trans>
          </Button>
        </div>
      )}
      {online && !useCache && !resultsBlocked && page?.next_cursor && (
        <Button
          variant="secondary"
          onPress={() => {
            const requested = page;
            const revision = queryRevision.current;
            void transport
              .request<BrowsePage>(
                connection,
                `${inventoryPaths.things}${query}&${qs({ cursor: page.next_cursor }).slice(1)}`,
              )
              .then((next) =>
                setPage((previous) =>
                  previous === requested
                    ? {
                        ...next,
                        items: [...previous.items, ...next.items],
                        categoryInheritedIds: [
                          ...(previous.categoryInheritedIds ?? []),
                          ...(next.categoryInheritedIds ?? []),
                        ],
                      }
                    : previous,
                ),
              )
              .catch((failed: unknown) => {
                if (queryRevision.current === revision) setError(failed);
              });
          }}
        >
          <Trans>Load more</Trans>
        </Button>
      )}
      {(selecting || done) && (
        <section
          aria-label={t`Selection`}
          className="kept-card sticky bottom-[calc(5.5rem+env(safe-area-inset-bottom))] z-10 shadow-sm"
        >
          {selecting ? (
            <>
              <p role="status" className="m-0 font-semibold">
                {t`${selectedCount} selected`}
                {hidden.size > 0 && (
                  <span className="font-normal text-ink-2">
                    {sep()}
                    {t`${hiddenCount} not shown`}
                  </span>
                )}
              </p>
              {!online && (
                <p className="m-0 text-small">
                  <Trans>Moving and editing several items needs a connection.</Trans>
                </p>
              )}
              {selected.length >= SELECTION_MAX && (
                <p className="m-0 text-small">
                  <Trans>You can select up to {SELECTION_MAX} items at a time.</Trans>
                </p>
              )}
              <div className="grid grid-cols-3 gap-2">
                <Button
                  isDisabled={!online || selected.length === 0}
                  onPress={() => openAction('move')}
                >
                  <Trans>Move</Trans>
                </Button>
                <Button
                  isDisabled={!online || selected.length === 0}
                  onPress={() => openAction('edit')}
                >
                  <Trans>Edit</Trans>
                </Button>
                <Button variant="secondary" onPress={stopSelecting}>
                  <Trans>Cancel</Trans>
                </Button>
              </div>
            </>
          ) : null}
          {done && (
            <>
              <p role="status" className="m-0 [overflow-wrap:anywhere]">
                {done.action === 'move' ? (
                  <>
                    <Plural value={done.count} one="Moved # item to" other="Moved # items to" />{' '}
                    <bdi>{done.to}</bdi>
                  </>
                ) : (
                  <Plural value={done.count} one="# item saved." other="# items saved." />
                )}
              </p>
              {undoError ? (
                <p role="alert" className="m-0">
                  {(isApiError(undoError) && undoError.hint) || errorText(undoError)}
                </p>
              ) : null}
              <div className="flex flex-wrap gap-2">
                {done.events.length > 0 && (
                  <Button
                    variant="secondary"
                    isDisabled={!online}
                    isPending={undoing}
                    onPress={() => void undo(done.events)}
                  >
                    <Trans>Undo</Trans>
                  </Button>
                )}
                <Button variant="ghost" isDisabled={undoing} onPress={() => setDone(undefined)}>
                  <Trans>Dismiss</Trans>
                </Button>
              </div>
            </>
          )}
        </section>
      )}
    </section>
  );
}

export function BrowseSearchField({
  label,
  query,
  onQuery,
}: {
  label: string;
  query: string;
  onQuery: (query: string) => void;
}) {
  return (
    <TextField
      label={label}
      value={query}
      onChange={onQuery}
      inputProps={{
        maxLength: 200,
        enterKeyHint: 'search',
        autoCapitalize: 'none',
        autoCorrect: 'off',
        onKeyDown: (event) => {
          if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
            event.preventDefault();
            event.currentTarget.blur();
          }
        },
      }}
    />
  );
}

type BrowseRouteProps = Omit<
  ComponentProps<typeof Browse>,
  'filters' | 'cachedPage' | 'onCachedPage' | 'onFilters' | 'onAssistant' | 'onPhotoSearch'
> & {
  initialFilters: BrowseFilters;
  landing?: {
    locationId?: string;
    pins: ReturnType<typeof useBrowsePins>;
    onAllItems: () => void;
  };
  onLayout: (layout: Pick<BrowseFilters, 'grid' | 'sort'>) => void;
  onAssistant: (query: string) => void;
  onPhotoSearch: (intent: VisualSearchIntent) => void;
};

export function BrowseRoute({
  initialFilters,
  landing,
  onLayout,
  onPhotoSearch,
  onAssistant,
  ...props
}: BrowseRouteProps) {
  const { t } = useLingui();
  const [filters, setFilters] = useState(initialFilters);
  const layoutSort = useRef(initialFilters.sort);
  const [cachedPage, setCachedPage] = useState(1);
  const [chosenLocation, setChosenLocation] = useState<string>();
  const current =
    props.cache.locations.find(({ id }) => id === chosenLocation) ??
    props.cache.locations.find(({ id }) => id === landing?.locationId) ??
    props.cache.locations[0];
  const onFilters = (next: BrowseFilters, fromSavedView = false) => {
    const rememberSort = !fromSavedView && next.sort !== filters.sort;
    if (rememberSort) layoutSort.current = next.sort;
    if (next.grid !== filters.grid || rememberSort) {
      onLayout({ grid: next.grid, sort: layoutSort.current });
    }
    setFilters(next);
  };
  const results = {
    ...props,
    filters,
    cachedPage,
    onCachedPage: setCachedPage,
    onFilters,
  };
  if (!landing) {
    return (
      <Browse
        {...results}
        savedViews={filters.mode === 'all'}
        onAssistant={() => onAssistant(filters.q)}
        onPhotoSearch={(mode) => onPhotoSearch({ mode, text: filters.q })}
      />
    );
  }
  return (
    <section className="grid gap-3">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0 wrap-anywhere">
          {props.cache.locations.length === 1 && current && (
            <bdi className="text-small text-ink-2">{current.name}</bdi>
          )}
          <h2 className="text-display font-semibold">
            <Trans>Browse</Trans>
          </h2>
        </div>
        <Button variant="secondary" onPress={landing.onAllItems}>
          <Layers size={16} aria-hidden />
          <Trans>All items</Trans>
        </Button>
      </header>
      {props.cache.locations.length > 1 && (
        <Select
          label={t`Location`}
          className="w-fit min-w-36 max-w-full"
          items={props.cache.locations}
          selectedKey={current?.id}
          onSelectionChange={(key) => setChosenLocation(key ? String(key) : undefined)}
        >
          {(item) => (
            <SelectItem id={item.id} textValue={item.name}>
              <bdi>{item.name}</bdi>
            </SelectItem>
          )}
        </Select>
      )}
      <BrowseSearchField
        label={t`Search inventory`}
        query={filters.q}
        onQuery={(q) => {
          setCachedPage(1);
          setFilters((previous) => ({ ...previous, q }));
        }}
      />
      <PhotoSearchActions
        compact
        online={props.online}
        onOpen={(mode) => onPhotoSearch({ mode, text: filters.q })}
      />
      {landing.pins.failed && (
        <p role="alert">
          <Trans>Could not load or save pinned places.</Trans>
        </p>
      )}
      <BrowsePlaces
        cache={props.cache}
        connection={props.connection}
        online={props.online}
        locationId={current?.id}
        query={filters.q}
        pins={landing.pins.pins}
        pinBusy={landing.pins.busy}
        onUnpin={(pin) => void landing.pins.toggle(pin)}
        onOpen={props.onOpen}
      />
      {inventorySearchTerm(filters.q) && (
        <div className="grid gap-2">
          <h3 className="kept-card-title">
            <Trans>Items</Trans>
          </h3>
          <Browse {...results} embedded />
        </div>
      )}
    </section>
  );
}
