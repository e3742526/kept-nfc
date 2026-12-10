import { legacyCodeKey } from '@kept/shared';
import { describe, expect, it, vi } from 'vitest';
import { capacitorAdapters, type PlatformAdapters } from './adapters';
import type { Connection } from './bridge';
import { browseDefaults, cachedBrowse } from './browse';
import type { BrowseFilters } from './browse-filters';
import {
  type InventoryCache,
  inventoryPath,
  inventorySearchTerm,
  loadDetail,
  loadInventory,
  localInventorySearch,
  pendingForRecord,
  survivingDetails,
} from './inventory';

const connection: Connection = {
  id: 'https://kept.example.com|user-1|epoch-1',
  origin: 'https://kept.example.com',
  account: 'user-1',
  epoch: 'epoch-1',
};

describe('inventory search phrases', () => {
  it.each([
    ['find matilda Jane', 'matilda Jane'],
    ['  Could you find me Matilda Jane? ', 'Matilda Jane'],
    ['Where are the 10 mm bits?', '10 mm bits'],
    ['please search for CAFÉ!', 'CAFÉ'],
    ['look for TMP-A09Z-0001', 'TMP-A09Z-0001'],
    ['find صندوق', 'صندوق'],
    ['find "The North Face"', '"The North Face"'],
    ['"Find My iPhone"', '"Find My iPhone"'],
    ['Finding Nemo', 'Finding Nemo'],
    ['Find-001', 'Find-001'],
    ['find me?', 'find me?'],
    ['where is the?', 'where is the?'],
    ['who made this?', 'who made this?'],
  ])('interprets %s as %s', (input, expected) => {
    expect(inventorySearchTerm(input)).toBe(expected);
  });
});

describe('inventory snapshot, path, and offline search', () => {
  it('removes financial attachments from previously cached details', () => {
    const detail = {
      id: 'box',
      notes: null,
      attachments: [
        { id: 'paper', name: 'Manual', role: 'document' as const },
        { id: 'receipt', name: 'Receipt', role: 'receipt' as const },
        { id: 'invoice', name: 'Invoice', role: 'invoice' as const },
      ],
    };
    const things = [{ id: 'box' }] as InventoryCache['things'];
    expect(survivingDetails({ box: detail }, things).box?.attachments).toEqual([
      detail.attachments[0],
    ]);
  });

  it('loads a document beyond the first 100 photos', async () => {
    const photos = Array.from({ length: 100 }, (_, id) => ({ id: String(id), role: 'photo' }));
    const manual = { id: 'manual', role: 'document' };
    const request = vi.fn(async (_connection: Connection, url: string) => {
      if (!url.includes('/attachments')) return { id: 'item' };
      return url.includes('cursor=more')
        ? { items: [manual], next_cursor: null }
        : { items: photos, next_cursor: 'more' };
    });
    const transport = {
      ...capacitorAdapters.transport,
      request: request as PlatformAdapters['transport']['request'],
    };
    const detail = await loadDetail(connection, 'item', { ...capacitorAdapters, transport });
    expect(detail.attachments).toHaveLength(101);
    expect(detail.attachments.at(-1)).toEqual(manual);
  });

  it('builds readable location paths and searches names, notes, codes, and attachments', () => {
    const cache: InventoryCache = {
      asOf: '2026-11-22T20:00:00Z',
      truncated: false,
      locations: [
        {
          id: 'loc-1',
          ownerAccountId: 'acc-1',
          name: 'Home',
          kind: 'home',
          timezone: 'UTC',
          languages: ['en'],
          role: 'owner',
          effectiveModules: [],
          unplacedPlaceId: 'place-1',
          suggestRadiusM: 100,
        },
      ],
      types: [],
      places: [
        {
          id: 'place-1',
          locationId: 'loc-1',
          parentId: null,
          name: 'Garage',
          kindKey: 'room',
          icon: null,
          isUnplaced: false,
          sort: 0,
          deleted: false,
        },
        {
          id: 'place-2',
          locationId: 'loc-1',
          parentId: 'place-1',
          name: 'Shelf B',
          kindKey: 'shelf',
          icon: null,
          isUnplaced: false,
          sort: 1,
          deleted: false,
        },
      ],
      things: [
        {
          id: 'box-1',
          locationId: 'loc-1',
          shortCode: '7KQ4MZ',
          labelPrinted: true,
          name: 'Holiday Box',
          typeId: 't-box',
          placeId: 'place-2',
          containerId: null,
          quantity: '1',
          aliases: {},
          lifecycle: 'in_use',
          reviewState: 'confirmed',
          locationUncertain: false,
          lastSeenAt: null,
          coverFileId: null,
          isContainer: true,
          tagIds: ['seasonal', 'garage'],
          deleted: false,
        },
        {
          id: 'item-1',
          locationId: 'loc-1',
          shortCode: '8AB2CD',
          labelPrinted: false,
          name: 'Decorations',
          typeId: null,
          placeId: null,
          containerId: 'box-1',
          quantity: '1',
          aliases: { en: ['Wreath'], ar: ['الكابل'] },
          lifecycle: 'in_use',
          reviewState: 'confirmed',
          locationUncertain: false,
          lastSeenAt: null,
          coverFileId: null,
          isContainer: false,
          deleted: false,
        },
      ],
      codes: [
        {
          code: '7KQ4MZ',
          locationId: 'loc-1',
          state: 'assigned',
          thingId: 'box-1',
          placeId: null,
          isPrimary: true,
        },
      ],
      legacyCodes: [],
      details: {
        'item-1': {
          id: 'item-1',
          notes: 'Fragile ornaments stored in foam',
          attachments: [{ id: 'att-1', name: 'tree-assembly.pdf', role: 'document' }],
        },
      },
    };

    const target = cache.things[1];
    const detail = cache.details['item-1'];
    if (!target || !detail) throw new Error('Expected fixture with a second thing and details');
    expect(inventoryPath(cache, target)).toEqual(['Home', 'Garage', 'Shelf B', 'Holiday Box']);
    expect(localInventorySearch(cache, 'fragile').map((t) => t.id)).toEqual(['item-1']);
    expect(localInventorySearch(cache, 'assembly').map((t) => t.id)).toEqual(['item-1']);
    expect(localInventorySearch(cache, '7KQ4MZ').map((t) => t.id)).toEqual(['box-1']);
    expect(localInventorySearch(cache, 'wreath').map((t) => t.id)).toEqual(['item-1']);
    expect(localInventorySearch(cache, 'reath')).toEqual([]);
    expect(localInventorySearch(cache, 'كابل assembly').map((t) => t.id)).toEqual(['item-1']);
    expect(localInventorySearch(cache, '7KQ4MZ', 0)).toEqual([]);
    expect(localInventorySearch(cache, '7KQ4MZ', Infinity).map((t) => t.id)).toEqual(['box-1']);
    const revised = {
      ...cache,
      details: { ...cache.details, 'item-1': { ...detail, notes: 'Café' } },
    };
    expect(localInventorySearch(revised, 'cafe').map((t) => t.id)).toEqual(['item-1']);
    expect(localInventorySearch(revised, 'fragile')).toEqual([]);
    expect(localInventorySearch(cache, 'fragile').map((t) => t.id)).toEqual(['item-1']);
    expect(localInventorySearch({ ...revised, details: {} }, 'cafe')).toEqual([]);
    expect(localInventorySearch(revised, 'assembly').map((t) => t.id)).toEqual(['item-1']);
    expect(localInventorySearch({ ...cache, details: {} }, 'assembly')).toEqual([]);

    const codes = cache.codes.map((code) => ({ ...code, code: '4NQC8Y' }));
    const relabeled = { ...cache, codes };
    expect(localInventorySearch(relabeled, '4NQC8Y').map((t) => t.id)).toEqual(['box-1']);
    expect(localInventorySearch(cache, '4NQC8Y')).toEqual([]);
    expect(localInventorySearch({ ...relabeled, codes: [] }, '4NQC8Y')).toEqual([]);
    const imported = {
      ...cache,
      legacyCodes: [
        {
          locationId: target.locationId,
          source: 'fixture',
          sourceCollection: 'boxes',
          code: 'legacy123',
          thingId: target.id,
          placeId: null,
        },
      ],
    };
    expect(localInventorySearch(imported, 'legacy123').map((t) => t.id)).toEqual(['item-1']);
    expect(localInventorySearch(cache, 'legacy123')).toEqual([]);
    expect(inventoryPath({ ...cache, things: [target] }, target)).toEqual(['Home']);

    const browseIds = (filters: Partial<BrowseFilters>) =>
      cachedBrowse(cache, { ...browseDefaults, ...filters }).map(({ id }) => id);
    const filters: Partial<BrowseFilters> = {
      rooms: ['place-1'],
      tags: ['seasonal', 'garage'],
      sort: 'location',
      categoryMode: 'all',
    };
    expect(browseIds({ ...filters, inherit: true })).toEqual(['box-1', 'item-1']);
    expect(browseIds(filters)).toEqual(['box-1']);
    expect(browseIds({ ...filters, inherit: true, nested: false })).toEqual([]);
    expect(browseIds({ rooms: ['elsewhere'], q: 'wreath', groupMode: 'any' })).toEqual(['item-1']);
  });

  it('paginates snapshots, applies tombstones, and preserves surviving details', async () => {
    let savedCache = JSON.stringify({
      asOf: '2026-11-22T19:00:00Z',
      personal: { id: 'personal', hide: true },
      truncated: false,
      locations: [],
      types: [],
      places: [],
      things: [],
      codes: [],
      legacyCodes: [],
      details: {
        't-keep': { id: 't-keep', notes: 'Saved note', attachments: [] },
        't-gone': { id: 't-gone', notes: 'Deleted note', attachments: [] },
      },
    } satisfies InventoryCache);

    const request = vi
      .fn()
      .mockResolvedValueOnce({
        asOf: '2026-11-22T20:00:00Z',
        complete: false,
        nextCursor: 'page-2',
        locations: [
          {
            id: 'loc-1',
            ownerAccountId: 'acc-1',
            name: 'Home',
            kind: 'home',
            timezone: 'UTC',
            languages: ['en'],
            role: 'owner',
            effectiveModules: [],
            unplacedPlaceId: 'place-1',
            suggestRadiusM: 100,
          },
        ],
        types: { items: [] },
        changes: {
          places: [],
          things: [
            {
              id: 't-keep',
              locationId: 'loc-1',
              shortCode: '7KQ4MZ',
              labelPrinted: false,
              name: 'Box',
              typeId: null,
              placeId: 'place-1',
              containerId: null,
              quantity: '1',
              aliases: {},
              lifecycle: 'in_use',
              reviewState: 'confirmed',
              locationUncertain: false,
              lastSeenAt: null,
              coverFileId: null,
              isContainer: true,
              deleted: false,
            },
            {
              id: 't-gone',
              locationId: 'loc-1',
              shortCode: null,
              labelPrinted: false,
              name: 'Old',
              typeId: null,
              placeId: 'place-1',
              containerId: null,
              quantity: '1',
              aliases: {},
              lifecycle: 'in_use',
              reviewState: 'confirmed',
              locationUncertain: false,
              lastSeenAt: null,
              coverFileId: null,
              isContainer: false,
              deleted: false,
            },
          ],
          codes: [],
          legacyCodes: [],
        },
        removed: [],
        revokedLocationIds: [],
      })
      .mockResolvedValueOnce({
        asOf: '2026-11-22T20:00:01Z',
        complete: true,
        nextCursor: null,
        locations: [
          {
            id: 'loc-1',
            ownerAccountId: 'acc-1',
            name: 'Home',
            kind: 'home',
            timezone: 'UTC',
            languages: ['en'],
            role: 'owner',
            effectiveModules: [],
            unplacedPlaceId: 'place-1',
            suggestRadiusM: 100,
          },
        ],
        types: { items: null },
        changes: { places: [], things: [], codes: [], legacyCodes: [] },
        removed: [{ entityType: 'thing', entityId: 't-gone', locationId: 'loc-1' }],
        revokedLocationIds: [],
      });

    const adapters: PlatformAdapters = {
      ...capacitorAdapters,
      transport: { ...capacitorAdapters.transport, request },
      outbox: {
        ...capacitorAdapters.outbox,
        async cached(_connection, projection) {
          expect(projection).toBe('inventoryRefresh');
          const { personal, types, tags, details } = JSON.parse(savedCache);
          return JSON.stringify({ personal, types, tags, details });
        },
        async saveCache(_conn, data) {
          savedCache = data;
        },
      },
    };

    const next = await loadInventory(connection, adapters);
    expect(next.things.map((t) => t.id)).toEqual(['t-keep']);
    expect(Object.keys(next.details)).toEqual(['t-keep']);
    expect(next.personal).toEqual({ id: 'personal', hide: true });
  });

  it('rebuilds malformed cache and reuses catalog hashes across completed refreshes', async () => {
    let savedCache: string | undefined = '{malformed';
    const base = {
      asOf: '2026-11-22T20:00:00Z',
      locations: [],
      changes: { places: [], things: [], codes: [], legacyCodes: [] },
      removed: [],
    };
    const types = { hash: 'types-v1', items: [{ id: 'type-1', name: 'Tool' }] };
    const tags = { hash: 'tags-v1', items: [{ id: 'tag-1', label: 'Repair' }] };
    const changedTags = { hash: 'tags-v2', items: [] };
    const request = vi
      .fn()
      .mockResolvedValueOnce({ ...base, types, tags, complete: false, nextCursor: 'second' })
      .mockResolvedValueOnce({
        ...base,
        types: { hash: types.hash },
        tags: changedTags,
        complete: true,
      })
      .mockResolvedValueOnce({
        ...base,
        types: { hash: types.hash },
        tags: { hash: changedTags.hash },
        complete: false,
        nextCursor: 'interrupted',
      })
      .mockRejectedValueOnce(new Error('Interrupted snapshot'));
    const adapters: PlatformAdapters = {
      ...capacitorAdapters,
      transport: { ...capacitorAdapters.transport, request },
      outbox: {
        ...capacitorAdapters.outbox,
        cached: async () => savedCache,
        saveCache: vi.fn(async (_connection, data) => {
          savedCache = data;
        }),
        getValue: async () => undefined,
      },
    };
    const first = await loadInventory(connection, adapters);
    expect(first).toMatchObject({
      types: types.items,
      typesHash: types.hash,
      tags: changedTags.items,
      tagsHash: changedTags.hash,
    });
    const completedCache = savedCache;
    await expect(loadInventory(connection, adapters)).rejects.toMatchObject({
      message: expect.stringContaining('Interrupted snapshot'),
    });
    expect(savedCache).toBe(completedCache);
    expect(adapters.outbox.saveCache).toHaveBeenCalledOnce();
    expect(
      request.mock.calls.map(([, path]) =>
        Object.fromEntries(new URL(path, connection.origin).searchParams),
      ),
    ).toEqual([
      { limit: '1000' },
      { limit: '1000', cursor: 'second', typesHash: types.hash, tagsHash: tags.hash },
      { limit: '1000', typesHash: types.hash, tagsHash: changedTags.hash },
      { limit: '1000', cursor: 'interrupted', typesHash: types.hash, tagsHash: changedTags.hash },
    ]);
  });

  it('keeps a moved row and removes a legacy code by its snapshot key', async () => {
    const oldLocation = 'loc-old';
    const currentLocation = 'loc-current';
    const thing = { id: 't-moved', locationId: currentLocation, name: 'Drill' };
    const goneCode = {
      locationId: oldLocation,
      source: 'own',
      sourceCollection: '',
      code: 'LABEL',
      thingId: 'old-thing',
      placeId: null,
    };
    const keptCode = { ...goneCode, locationId: currentLocation, thingId: thing.id };
    const request = vi.fn().mockResolvedValue({
      asOf: '2026-11-22T20:00:00Z',
      locations: [{ id: oldLocation }, { id: currentLocation }],
      types: { hash: 'types-v1', items: [] },
      changes: { places: [], things: [thing], codes: [], legacyCodes: [goneCode, keptCode] },
      removed: [
        { locationId: oldLocation, entityType: 'thing', entityId: thing.id },
        { locationId: oldLocation, entityType: 'legacy_code', entityId: legacyCodeKey(goneCode) },
      ],
      complete: true,
    });
    const adapters: PlatformAdapters = {
      ...capacitorAdapters,
      transport: { ...capacitorAdapters.transport, request },
      outbox: {
        ...capacitorAdapters.outbox,
        cached: async () => undefined,
        saveCache: vi.fn(),
        getValue: async () => undefined,
      },
    };
    const next = await loadInventory(connection, adapters);
    expect(next.things).toEqual([thing]);
    expect(next.legacyCodes).toEqual([keptCode]);
  });

  it('filters pending captures by destination box', () => {
    const entries = [
      {
        capture: {
          id: 'c-1',
          payload: JSON.stringify({ locationId: 'loc-1', boxId: 'box-1', name: 'Lights' }),
          takenAt: '2026-11-22T20:00:00Z',
          files: [],
        },
      },
      {
        capture: {
          id: 'c-2',
          payload: JSON.stringify({ locationId: 'loc-1', boxId: 'box-2', name: 'Tools' }),
          takenAt: '2026-11-22T20:00:00Z',
          files: [],
        },
      },
    ];
    expect(pendingForRecord(entries, 'box-1').map((e) => e.capture.id)).toEqual(['c-1']);
  });
});
