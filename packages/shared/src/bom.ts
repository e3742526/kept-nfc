import { z } from 'zod';
import { normalize } from './normalize.js';

export const BOM_MAX_LINES = 200;
export const BOM_MAX_PASTE = 100_000;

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

function similarity(a: Words, b: Words): number {
  if (a.specs && b.specs && a.specs !== b.specs) return 0;
  let shared = 0;
  for (const word of a.tokens) if (b.tokens.has(word)) shared += 1;
  return shared >= 2 ? shared / (a.tokens.size + b.tokens.size - shared) : 0;
}

function addToIndex<T>(index: Map<string, Set<T>>, value: string, item: T) {
  if (!value) return;
  const items = index.get(value);
  if (items) items.add(item);
  else index.set(value, new Set([item]));
}

function itemIndex<T extends BomInventoryItem>(inventory: T[]) {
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
    similar(description: string): T[] {
      const query = wordsOf(description);
      if (query.tokens.size < 2) return [];
      const possible = new Set<T>();
      for (const term of query.tokens) {
        for (const item of tokens.get(term) ?? []) possible.add(item);
      }
      return [...possible]
        .map((item) => ({ item, score: similarity(query, words.get(item) as Words) }))
        .filter(({ score }) => score >= 2 / 3)
        .sort((a, b) => b.score - a.score || compareStock(a.item, b.item))
        .map(({ item }) => item);
    },
  };
}

function compareStock(a: BomInventoryItem, b: BomInventoryItem) {
  return b.quantity - a.quantity || a.id.localeCompare(b.id);
}

function distinctValues<T extends BomInventoryItem>(items: T[], field: 'model' | 'barcode') {
  return new Set(items.map((item) => normalize(item[field] ?? '')).filter(Boolean)).size;
}

function findMatch<T extends BomInventoryItem>(
  index: ReturnType<typeof itemIndex<T>>,
  line: BomLine,
) {
  const partNumber = normalize(line.partNumber ?? '');
  const description = normalize(line.description ?? '');
  const key = partNumber || description;
  const identifiers = index.identifiers.get(key);
  if (identifiers) {
    const items = [...identifiers].sort(compareStock);
    return { items, reason: 'identifier' as const, exact: distinctValues(items, 'model') <= 1 };
  }

  const searchName = description || partNumber;
  const names = index.names.get(searchName);
  if (names) {
    const items = [...names].sort(compareStock);
    const exact =
      !partNumber && distinctValues(items, 'model') <= 1 && distinctValues(items, 'barcode') <= 1;
    return { items, reason: 'name' as const, exact };
  }

  const aliases = index.aliases.get(searchName);
  if (aliases)
    return { items: [...aliases].sort(compareStock), reason: 'alias' as const, exact: false };
  return { items: index.similar(searchName), reason: 'similar' as const, exact: false };
}

/** Allocate each inventory quantity once. Exact identifiers take precedence over exact names. */
export function matchBom<T extends BomInventoryItem>(
  lines: BomLine[],
  inventory: T[],
): Result<T>[] {
  const index = itemIndex(inventory);
  const work = lines.map((line, indexInBom) => ({
    line,
    indexInBom,
    match: findMatch(index, line),
  }));
  const remaining = new Map(inventory.map((item) => [item.id, units(item.quantity)]));
  const results: Result<T>[] = [];
  work.sort(
    (a, b) =>
      Number(b.match.exact) - Number(a.match.exact) ||
      Number(b.match.reason === 'identifier') - Number(a.match.reason === 'identifier') ||
      a.match.items.length - b.match.items.length,
  );

  for (const { line, indexInBom, match } of work) {
    const required = units(line.quantity);
    let available = 0;
    let needed = required;
    const candidates: Candidate<T>[] = [];
    // Preserve similarity rank for suggestions. For exact matches, show the bins that can
    // still fill the request before bins whose stock was counted on earlier rows.
    if (match.exact) {
      match.items.sort((a, b) => (remaining.get(b.id) ?? 0) - (remaining.get(a.id) ?? 0));
    }
    for (const item of match.items) {
      const stock = remaining.get(item.id) ?? 0;
      if (candidates.length < 5) {
        candidates.push({ item, reason: match.reason, available: stock / UNIT_SCALE });
      }
      if (!match.exact) continue;
      available += stock;
      const used = Math.min(needed, stock);
      remaining.set(item.id, stock - used);
      needed -= used;
    }
    const matchCount = match.items.length;
    const status = match.exact ? (needed ? 'short' : 'covered') : matchCount ? 'review' : 'missing';
    results[indexInBom] = {
      status,
      available: available / UNIT_SCALE,
      shortage: status === 'review' ? null : needed / UNIT_SCALE,
      matchCount,
      candidates,
    };
  }
  return results;
}
