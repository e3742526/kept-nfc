import { NativeBrowseViewQuerySchema } from '@kept/shared';
import { describe, expect, it } from 'vitest';
import { type BrowseFilters, browseDefaults } from './browse-filters';
import { browseViewAvailability, browseViewQuery, restoreBrowseView } from './browse-views';
import type { InventoryCache } from './inventory';

const id = '11111111-1111-7111-8111-111111111111';
const cache: InventoryCache = {
  asOf: '',
  truncated: false,
  locations: [],
  types: [],
  tags: [],
  places: [],
  things: [],
  codes: [],
  legacyCodes: [],
  details: {},
};

describe('native Browse saved query', () => {
  it('round-trips every filter and preserves the current layout', () => {
    const filters: BrowseFilters = {
      ...browseDefaults,
      q: 'find HDMI cable',
      rooms: [id],
      bins: [id],
      tags: [id],
      types: [id],
      brands: [id],
      categoryMode: 'all',
      groupMode: 'any',
      nested: false,
      inherit: true,
      untagged: true,
      state: 'uncertain',
      sort: 'location',
    };
    const query = browseViewQuery(filters);
    expect(NativeBrowseViewQuerySchema.parse(query)).toEqual(query);
    expect(restoreBrowseView(query, true)).toEqual({ ...filters, grid: true });
  });

  it('restores every sort and status without leaking the previous view’s filters', () => {
    for (const sort of ['name', 'recorded', 'updated', 'lastSeen', 'location'] as const) {
      for (const state of ['all', 'unplaced', 'uncertain', 'archived'] as const) {
        const filters = { ...browseDefaults, sort, state };
        expect(restoreBrowseView(browseViewQuery(filters), false)).toEqual(filters);
      }
    }
  });

  it('blocks unavailable selection even for match-any and flags unsupported offline options', () => {
    expect(
      browseViewAvailability(cache, { ...browseDefaults, rooms: [id], groupMode: 'any' }, true),
    ).toBe('unavailable');
    expect(
      browseViewAvailability(cache, { ...browseDefaults, tags: [id], sort: 'name' }, false),
    ).toBe('unavailable');
    expect(
      browseViewAvailability(cache, { ...browseDefaults, brands: [id], sort: 'name' }, false),
    ).toBe('connection');
    expect(browseViewAvailability(cache, browseDefaults, false)).toBe('connection');
    expect(
      browseViewAvailability(cache, { ...browseDefaults, sort: 'lastSeen' }, false),
    ).toBeUndefined();
  });
});
