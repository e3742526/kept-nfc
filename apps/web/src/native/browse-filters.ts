import type { NATIVE_BROWSE_SORTS } from '@kept/shared';

export type Sort = (typeof NATIVE_BROWSE_SORTS)[number];
export type BrowseFilters = {
  q: string;
  rooms: string[];
  tags: string[];
  bins: string[];
  types: string[];
  brands: string[];
  categoryMode: 'any' | 'all';
  groupMode: 'any' | 'all';
  nested: boolean;
  inherit: boolean;
  untagged: boolean;
  state: 'all' | 'unplaced' | 'uncertain' | 'archived';
  mode: 'all' | 'bins' | 'categories';
  sort: Sort;
  grid: boolean;
};
export const browseDefaults: BrowseFilters = {
  q: '',
  rooms: [],
  tags: [],
  bins: [],
  types: [],
  brands: [],
  categoryMode: 'any',
  groupMode: 'all',
  nested: true,
  inherit: false,
  untagged: false,
  state: 'all',
  mode: 'all',
  sort: 'recorded',
  grid: false,
};
