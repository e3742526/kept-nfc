import { builtinType, type SnapThing } from '@kept/shared';
import { Trans, useLingui } from '@lingui/react/macro';
import { CornerDownLeft, MessageSquare, Package, Plus } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { inventoryPaths, qs } from '@/api/inventory/paths';
import type { Brand, Page, ThingRow } from '@/api/inventory/types';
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
import { CategoryEditor } from './category-editor';
import type { Destination } from './destination';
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
  onRooms,
  onAssistant,
  onAskAssistant,
  onAuthError,
  onInventoryChanged,
}: {
  connection: Connection;
  online: boolean;
  cache: InventoryCache;
  filters: BrowseFilters;
  onFilters: (next: BrowseFilters) => void;
  cachedPage: number;
  onCachedPage: (page: number) => void;
  onBack: () => void;
  onOpen: (target: Target) => void;
  onCreateContainer?: () => void;
  onReportMissing?: () => void;
  onAddToBox: (destination: Destination) => void;
  onPhotoSearch: (mode: VisualSearchIntent['mode']) => void;
  onRooms: () => void;
  onAssistant: () => void;
  /** Asks the assistant with these words; absent when it can't answer now. */
  onAskAssistant?: (question: string) => void;
  onAuthError: (reason: 'expired' | 'restored') => void;
  onInventoryChanged: () => void;
}) {
  const { t } = useLingui();
  const typeName = useTypeName();
  const { transport } = usePlatform();
  const errorText = useErrorText();
  const [page, setPage] = useState<BrowsePage>();
  const [error, setError] = useState<unknown>();
  const [revision, setRevision] = useState(0);
  const [advanced, setAdvanced] = useState(false);
  const [brands, setBrands] = useState<Brand[]>([]);
  const [account, setAccount] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const resultsStatus = useRef<HTMLParagraphElement>(null);
  const queryRevision = useRef(0);
  const rooms = useMemo(
    () => cache.places.filter((p) => p.kindKey === 'room' && !p.isUnplaced),
    [cache.places],
  );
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
  useEffect(() => {
    setBrands([]);
    if (!accountId || !advanced || !online) return;
    let active = true;
    void transport
      .request<Page<Brand>>(
        connection,
        inventoryPaths.accountRegistry(accountId, 'brands') + qs({ limit: 80 }),
      )
      .then((result) => {
        if (active) setBrands(result.items);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [accountId, advanced, online, connection, transport]);
  const query = qs({
    count: 1,
    limit: PAGE_SIZE,
    q: inventorySearchTerm(f.q),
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
    onFilters({ ...f, ...patch });
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: revision refreshes the active query after a write.
  useEffect(() => {
    queryRevision.current++;
    setPage(undefined);
    setError(undefined);
    if (!online) return;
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
  }, [online, transport, connection, query, revision]);
  useEffect(() => {
    if (isAuthRefusal(error)) onAuthError('expired');
    else if (isRestoreEpochMismatch(error)) onAuthError('restored');
  }, [error, onAuthError]);
  const useCache = !online || !!error || (!!page && page.total === undefined);
  const displayedSort =
    useCache && (f.sort === 'recorded' || f.sort === 'updated') ? 'name' : f.sort;
  const needsOnlineFilter = useCache && f.brands.length > 0;
  const cachedMatches = useMemo(
    () => (useCache && !needsOnlineFilter ? cachedBrowse(cache, f) : []),
    [cache, f, needsOnlineFilter, useCache],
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
  const rows = useCache
    ? cachedRows
    : (page?.items.map((thing) => ({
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
    if (f.mode !== 'bins') return undefined;
    const counts = new Map<string, number>();
    for (const item of cache.things) {
      if (item.containerId !== null && item.reviewState === 'confirmed')
        counts.set(item.containerId, (counts.get(item.containerId) ?? 0) + 1);
    }
    return counts;
  }, [cache.things, f.mode]);
  const cachedThings = directContents && thingsById(cache.things);
  const count = needsOnlineFilter ? undefined : useCache ? cachedMatches.length : page?.total;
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
  const missingItems = f.state === 'uncertain' && f.mode === 'all';
  return (
    <section className="grid gap-3">
      <ScreenHeader
        title={
          missingItems ? (
            <Trans>Missing items</Trans>
          ) : f.mode === 'bins' ? (
            <Trans>Containers</Trans>
          ) : f.mode === 'categories' ? (
            <Trans>Categories</Trans>
          ) : (
            <Trans>Items</Trans>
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
      {missingItems && onReportMissing && (
        <Button className="justify-self-start" onPress={onReportMissing}>
          <Plus size={16} aria-hidden />
          <Trans>Report missing item</Trans>
        </Button>
      )}
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" onPress={onRooms}>
          <Trans>Rooms</Trans>
        </Button>
        {(
          [
            { id: 'all', name: t`Items` },
            { id: 'categories', name: t`Categories` },
            { id: 'bins', name: t`Containers` },
          ] as const
        ).map((mode) => (
          <Button
            key={mode.id}
            variant="secondary"
            aria-pressed={f.mode === mode.id}
            onPress={() => update({ mode: mode.id })}
          >
            {mode.name}
          </Button>
        ))}
      </div>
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
      <PhotoSearchActions online={online} onOpen={onPhotoSearch} />
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" aria-expanded={advanced} onPress={() => setAdvanced(!advanced)}>
          <Trans>Filters</Trans>
        </Button>
        <Button
          variant="secondary"
          aria-pressed={f.grid}
          onPress={() => onFilters({ ...f, grid: !f.grid })}
        >
          <Trans>Grid</Trans>
        </Button>
        <Button
          variant="ghost"
          onPress={() => update({ ...browseDefaults, mode: f.mode, grid: f.grid })}
        >
          <Trans>Clear all</Trans>
        </Button>
      </div>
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
      <div className="flex flex-wrap gap-1">
        {(
          [
            ['rooms', rooms],
            ['bins', boxes],
            ['tags', tagOptions],
            ['types', cache.types],
            ['brands', brands],
          ] as const
        ).flatMap(([group, items]) =>
          f[group].map((id) => (
            <Button
              key={group + id}
              size="small"
              variant="secondary"
              onPress={() => update({ [group]: f[group].filter((key) => key !== id) })}
            >
              <bdi>{items.find((item) => item.id === id)?.name ?? id}</bdi>
              <span aria-hidden>×</span>
            </Button>
          )),
        )}
        {f.untagged && (
          <Button size="small" variant="secondary" onPress={() => update({ untagged: false })}>
            <Trans>Uncategorized</Trans>
            <span aria-hidden>×</span>
          </Button>
        )}
        {f.state !== 'all' && (
          <Button size="small" variant="secondary" onPress={() => update({ state: 'all' })}>
            {options.find((item) => item.id === f.state)?.name}
            <span aria-hidden>×</span>
          </Button>
        )}
      </div>
      {(advanced ||
        f.rooms.length + f.tags.length + f.bins.length + f.types.length + f.brands.length > 0) && (
        <p className="m-0 text-small">
          {f.groupMode === 'any' ? t`Match any filter group` : t`Match every filter group`}
          {sep()}
          {f.categoryMode === 'all'
            ? t`Require all selected categories`
            : t`Match any selected category`}
        </p>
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
      {(f.mode === 'categories' || selected.length > 0) && owner?.ownerAccountId && (
        <>
          {accounts.length > 1 && (
            <Select
              label={t`Account`}
              items={accounts}
              selectedKey={owner.id}
              onSelectionChange={(key) => {
                setAccount(accounts.find((l) => l.id === key)?.ownerAccountId ?? '');
                setSelected([]);
                update({ brands: [] });
              }}
            >
              {(item) => <SelectItem id={item.id}>{item.name}</SelectItem>}
            </Select>
          )}
          <CategoryEditor
            key={owner.ownerAccountId}
            connection={connection}
            online={online}
            accountId={owner.ownerAccountId}
            cached={tagOptions.filter((tag) => tag.accountId === owner.ownerAccountId)}
            manage={f.mode === 'categories' && (owner.role === 'owner' || owner.role === 'admin')}
            things={selected.length ? selected : undefined}
            onPick={(tag) =>
              update({ tags: [tag.id], untagged: false, inherit: false, groupMode: 'all' })
            }
            onChange={() => {
              setRevision((value) => value + 1);
              onInventoryChanged();
            }}
          />
        </>
      )}
      {useCache && (
        <p className="m-0 text-small text-ink-2">
          <span>
            <Trans>Showing cached inventory</Trans>
          </span>{' '}
          <Trans>Date sorting needs a connection.</Trans>
          {cache.truncated && (
            <>
              {' '}
              <Trans>Some items are missing from this device.</Trans>
            </>
          )}
        </p>
      )}
      {needsOnlineFilter && (
        <p>
          <Trans>Needs a connection</Trans>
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
      <ul className={f.grid ? 'grid grid-cols-2 gap-2' : 'grid gap-2'}>
        {rows.map((row) => {
          const contents = cachedThings?.has(row.id)
            ? (directContents?.get(row.id) ?? 0)
            : undefined;
          const writable = cache.locations.some(
            (l) =>
              l.id === row.locationId &&
              l.role !== 'viewer' &&
              l.ownerAccountId === owner?.ownerAccountId,
          );
          const selectable = online && writable;
          const name = row.name ?? t`Untitled`;
          const boxType = cache.types.find(
            (type) =>
              type.id === row.typeId && builtinType(type.builtinKey ?? '')?.parent === 'box_bin',
          );
          return (
            <li key={row.id} className="min-w-0">
              <div className="relative flex h-full min-w-0 items-stretch rounded-lg border border-line bg-surface">
                {selectable && (
                  <label
                    className={`flex size-11 shrink-0 cursor-pointer items-center justify-center ${
                      f.grid
                        ? 'absolute start-1 top-1 z-10 rounded-lg bg-surface shadow-sm'
                        : 'self-center'
                    }`}
                  >
                    <input
                      className="size-5 cursor-pointer"
                      type="checkbox"
                      checked={selected.includes(row.id)}
                      onChange={(event) =>
                        setSelected((prev) =>
                          event.target.checked
                            ? [...prev, row.id]
                            : prev.filter((id) => id !== row.id),
                        )
                      }
                    />
                    <span className="sr-only">
                      <Trans>Select</Trans> <bdi>{name}</bdi>
                    </span>
                  </label>
                )}
                <Button
                  className={
                    f.grid
                      ? `min-w-0 flex-1 flex-col items-start p-2${selectable && !row.thumb ? ' pt-12' : ''}`
                      : 'kept-phone-row min-w-0 flex-1'
                  }
                  variant="ghost"
                  onPress={() => onOpen({ id: row.id, locationId: row.locationId, kind: 'thing' })}
                >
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
                    <span className="text-small">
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
                </Button>
                {f.mode === 'bins' &&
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
      {online && !useCache && page?.next_cursor && (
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
    </section>
  );
}
