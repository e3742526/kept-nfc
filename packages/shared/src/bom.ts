import { z } from 'zod';
import { normalize } from './normalize.js';

export const BOM_MAX_LINES = 200;
export const BOM_MAX_PASTE = 100_000;
const FUZZY_POSTING_BUDGET = 150_000;
const PREVIEW_SIZE = 5;

const UNIT_SCALE = 1000; // Thing quantities are stored to three decimal places.
const units = (quantity: number) => Math.round(quantity * UNIT_SCALE);

export const BomQuantity = z
  .number()
  .positive()
  .max(999_999_999.999)
  .refine((quantity) => units(quantity) / UNIT_SCALE === quantity);

const itemText = z.string().trim().min(1).max(400);
export const BomLineSchema = z
  .object({
    partNumber: itemText.optional(),
    description: itemText.optional(),
    quantity: BomQuantity,
  })
  .refine((line) => line.partNumber !== undefined || line.description !== undefined);

export const BomCheckBody = z.object({
  locationId: z.uuid().optional(),
  lines: z.array(BomLineSchema).min(1).max(BOM_MAX_LINES),
});
export type BomLine = z.infer<typeof BomLineSchema>;

const Reason = z.enum(['identifier', 'name', 'alias', 'similar']);
type Reason = z.infer<typeof Reason>;
const Status = z.enum(['covered', 'short', 'review', 'missing']);
export type BomStatus = z.infer<typeof Status>;

const resultFields = {
  status: Status,
  available: z.number(),
  shortage: z.number().nullable(),
  matchCount: z.number().int(),
  limited: z.literal(true).optional(),
};

export const BomCheckResult = z.object({
  rows: z.array(
    z.object({
      ...resultFields,
      candidates: z.array(
        z.object({
          id: z.uuid(),
          shortCode: z.string().nullable(),
          locationId: z.uuid(),
          name: z.string(),
          model: z.string().nullable(),
          barcode: z.string().nullable(),
          quantity: z.number(),
          path: z.array(z.string()),
          reason: Reason,
        }),
      ),
    }),
  ),
});
export type BomResults = z.infer<typeof BomCheckResult>['rows'];

export type BomInventoryItem = {
  id: string;
  name: string;
  model: string | null;
  barcode: string | null;
  shortCode: string | null;
  aliases: Record<string, string[]>;
  /** Quantity eligible to be counted as available, before this BOM is applied. */
  quantity: number;
};

type Candidate<T> = { item: T; reason: Reason; available: number };
type Result<T> = z.infer<z.ZodObject<typeof resultFields>> & { candidates: Candidate<T>[] };

type Words = { tokens: Set<string>; specs: string };
function wordsOf(text: string): Words {
  // Preserve decimals, fractions and dimensions in tokens shared by both descriptions.
  const tokens = new Set(text.match(/[\p{L}\p{N}]+(?:[./-]\p{N}+)*|[×]/gu) ?? []);
  const specs = [...tokens]
    .filter((word) => /\p{N}/u.test(word))
    .sort()
    .join(' ');
  return { tokens, specs };
}

function addToIndex<T>(index: Map<string, Set<T>>, value: string, item: T) {
  if (!value) return;
  const items = index.get(value);
  if (items) items.add(item);
  else index.set(value, new Set([item]));
}

function itemIndex<T extends BomInventoryItem>(inventory: T[], fuzzyBudget: number) {
  const identifiers = new Map<string, Set<T>>();
  const names = new Map<string, Set<T>>();
  const aliases = new Map<string, Set<T>>();
  const tokens = new Map<string, Set<T>>();
  const words = new Map<T, Words>();
  for (const item of inventory) {
    for (const identifier of [item.model, item.barcode, item.shortCode]) {
      if (identifier) addToIndex(identifiers, normalize(identifier), item);
    }
    for (const alias of Object.values(item.aliases).flat())
      addToIndex(aliases, normalize(alias), item);
    const name = normalize(item.name);
    addToIndex(names, name, item);
    const terms = wordsOf(name);
    words.set(item, terms);
    for (const token of terms.tokens) addToIndex(tokens, token, item);
  }

  return {
    identifiers,
    names,
    aliases,
    similar(description: string) {
      const query = wordsOf(description);
      const postings = [...query.tokens].map((term) => tokens.get(term));
      const cost = postings.reduce((sum, items) => sum + (items?.size ?? 0), 0);
      if (postings.filter(Boolean).length < 2) return { items: [], count: 0 };
      if (cost > fuzzyBudget) return { items: [], count: 0, limited: true as const };
      fuzzyBudget -= cost;
      const hits = new Map<T, number>();
      for (const posting of postings) {
        for (const item of posting ?? []) hits.set(item, (hits.get(item) ?? 0) + 1);
      }
      const preview: { item: T; score: number }[] = [];
      let count = 0;
      for (const [item, hitsForItem] of hits) {
        if (hitsForItem < 2) continue;
        const itemWords = words.get(item);
        if (!itemWords || (query.specs && itemWords.specs && query.specs !== itemWords.specs))
          continue;
        const score = hitsForItem / (query.tokens.size + itemWords.tokens.size - hitsForItem);
        if (score < 2 / 3) continue;
        count++;
        addPreview(
          preview,
          { item, score },
          (a, b) => b.score - a.score || compareStock(a.item, b.item),
        );
      }
      return { items: preview.map(({ item }) => item), count };
    },
  };
}

function compareStock(a: BomInventoryItem, b: BomInventoryItem) {
  return b.quantity - a.quantity || a.id.localeCompare(b.id);
}

function distinctValues<T extends BomInventoryItem>(items: T[], field: 'model' | 'barcode') {
  return new Set(items.map((item) => normalize(item[field] ?? '')).filter(Boolean)).size;
}

function addPreview<T>(preview: T[], item: T, compare: (a: T, b: T) => number) {
  const at = preview.findIndex((other) => compare(item, other) < 0);
  if (at > -1) preview.splice(at, 0, item);
  else if (preview.length < PREVIEW_SIZE) preview.push(item);
  if (preview.length > PREVIEW_SIZE) preview.pop();
}

type Match<T> = { items: T[]; reason: Reason; exact: boolean; count: number; limited?: true };

function findMatch<T extends BomInventoryItem>(
  index: ReturnType<typeof itemIndex<T>>,
  partNumber: string,
  description: string,
  cache: Map<string, Match<T>>,
): Match<T> {
  const key = partNumber || description;
  const searchName = description || partNumber;
  const identifiers = index.identifiers.get(key);
  const names = index.names.get(searchName);
  const aliases = index.aliases.get(searchName);
  const cacheKey = identifiers
    ? `identifier:${key}`
    : names
      ? `name:${Boolean(partNumber)}:${searchName}`
      : `search:${searchName}`;
  const cached = cache.get(cacheKey);
  if (cached) return cached;

  let match: Match<T>;
  if (identifiers) {
    const items = [...identifiers].sort(compareStock);
    match = {
      items,
      count: items.length,
      reason: 'identifier',
      exact: distinctValues(items, 'model') <= 1,
    };
  } else if (names) {
    const items = [...names].sort(compareStock);
    const exact =
      !partNumber && distinctValues(items, 'model') <= 1 && distinctValues(items, 'barcode') <= 1;
    match = { items, count: items.length, reason: 'name', exact };
  } else if (aliases) {
    match = {
      items: [...aliases].sort(compareStock),
      count: aliases.size,
      reason: 'alias',
      exact: false,
    };
  } else {
    match = { ...index.similar(searchName), reason: 'similar', exact: false };
  }
  cache.set(cacheKey, match);
  return match;
}

type Allocation<T> = { items: T[]; used: Map<T, number> };

function stockAllocator<T extends BomInventoryItem>(inventory: T[]) {
  const free = new Map(inventory.map((item) => [item, units(item.quantity)]));
  const owners = new Map<T, Set<Allocation<T>>>();
  const stock = (item: T) => free.get(item) ?? 0;

  function assign(row: Allocation<T>, item: T, amount: number) {
    free.set(item, stock(item) - amount);
    const used = (row.used.get(item) ?? 0) + amount;
    if (used === 0) {
      row.used.delete(item);
      owners.get(item)?.delete(row);
    } else {
      row.used.set(item, used);
      const rows = owners.get(item);
      if (rows) rows.add(row);
      else owners.set(item, new Set([row]));
    }
  }

  // A shortage can use spare stock indirectly. Follow assigned bins back through prior rows,
  // then rotate the allocations along that path without reducing any earlier row's total.
  function moveToSpare(root: Allocation<T>, need: number) {
    const reached = new Set<T>();
    const from = new Map<Allocation<T>, { item: T; row: Allocation<T> }>();
    const queue = [{ row: root, capacity: need }];
    const visitedSets = new Set<T[]>();
    for (const { row, capacity } of queue) {
      if (visitedSets.has(row.items)) continue;
      visitedSets.add(row.items);
      for (const item of row.items) {
        if (reached.has(item)) continue;
        reached.add(item);
        const qty = Math.min(capacity, stock(item));
        if (qty > 0) {
          let current = item;
          let owner = row;
          for (;;) {
            const previous = from.get(owner);
            if (previous) assign(owner, previous.item, -qty);
            assign(owner, current, qty);
            if (!previous) return qty;
            current = previous.item;
            owner = previous.row;
          }
        }
        for (const previous of owners.get(item) ?? []) {
          if (previous === root || from.has(previous)) continue;
          const available = Math.min(capacity, previous.used.get(item) ?? 0);
          from.set(previous, { item, row });
          queue.push({ row: previous, capacity: available });
        }
      }
    }
    return 0;
  }

  return (items: T[], required: number) => {
    const row: Allocation<T> = { items, used: new Map() };
    let needed = required;
    for (const item of [...items].sort((a, b) => stock(b) - stock(a))) {
      const qty = Math.min(needed, stock(item));
      if (qty > 0) assign(row, item, qty);
      needed -= qty;
      if (needed === 0) break;
    }
    while (needed > 0) {
      const moved = moveToSpare(row, needed);
      if (!moved) break;
      needed -= moved;
    }
    return row.used;
  };
}

/** Allocate stock once, retaining identifier precedence when total stock is insufficient. */
export function matchBom<T extends BomInventoryItem>(
  lines: BomLine[],
  inventory: T[],
  { fuzzyBudget = FUZZY_POSTING_BUDGET } = {},
): Result<T>[] {
  const index = itemIndex(inventory, fuzzyBudget);
  const cache = new Map<string, Match<T>>();
  const work = lines.map((line, indexInBom) => {
    const partNumber = normalize(line.partNumber ?? '');
    const description = normalize(line.description ?? '');
    const match = findMatch(index, partNumber, description, cache);
    return { required: units(line.quantity), indexInBom, match };
  });
  work.sort(
    (a, b) =>
      Number(b.match.exact) - Number(a.match.exact) ||
      Number(b.match.reason === 'identifier') - Number(a.match.reason === 'identifier') ||
      a.match.count - b.match.count,
  );

  const allocate = stockAllocator(inventory);
  const allocations = work.map(({ match, required }) =>
    match.exact ? allocate(match.items, required) : new Map<T, number>(),
  );
  const remaining = new Map(inventory.map((item) => [item, units(item.quantity)]));
  const results: Result<T>[] = [];
  for (const [i, { required, indexInBom, match }] of work.entries()) {
    const assigned = allocations[i] ?? new Map<T, number>();
    let available = 0;
    let needed = required;
    const candidates: Candidate<T>[] = [];
    for (const item of match.exact ? match.items : match.items.slice(0, PREVIEW_SIZE)) {
      const stock = remaining.get(item) ?? 0;
      const candidate = { item, reason: match.reason, available: stock / UNIT_SCALE };
      if (match.exact) {
        addPreview(
          candidates,
          candidate,
          (a, b) =>
            Number(assigned.has(b.item)) - Number(assigned.has(a.item)) ||
            b.available - a.available,
        );
        const used = assigned.get(item) ?? 0;
        available += stock;
        needed -= used;
        remaining.set(item, stock - used);
      } else candidates.push(candidate);
    }
    const status = match.exact
      ? needed
        ? 'short'
        : 'covered'
      : match.count || match.limited
        ? 'review'
        : 'missing';
    results[indexInBom] = {
      status,
      available: available / UNIT_SCALE,
      shortage: status === 'review' ? null : needed / UNIT_SCALE,
      matchCount: match.count,
      ...(match.limited ? { limited: true } : {}),
      candidates,
    };
  }
  return results;
}
