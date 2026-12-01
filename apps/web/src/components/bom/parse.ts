import {
  BOM_MAX_LINES,
  BOM_MAX_PASTE,
  type BomLine,
  BomLineSchema,
  BomQuantity,
  normalize,
} from '@kept/shared';
import Papa from 'papaparse';

const PART_HEADERS = new Set([
  'sku',
  'part',
  'partid',
  'partnumber',
  'partno',
  'partnum',
  'part#',
  'itemnumber',
  'itemno',
  'itemcode',
  'partcode',
  'mpn',
  'manufacturerpartnumber',
  'manufacturerpartno',
  'manufacturerpn',
  'model',
  'modelnumber',
  'barcode',
  'upc',
  'ean',
  'lcscpart#',
  'lcscpartnumber',
]);
const DESCRIPTION_HEADERS = new Set([
  'description',
  'desc',
  'name',
  'partname',
  'partdescription',
  'item',
  'itemname',
  'itemdescription',
  'component',
  'comment',
  'value',
  'material',
]);
const QUANTITY_HEADERS = new Set([
  'qty',
  'quantity',
  'required',
  'qtyrequired',
  'quantityrequired',
  'count',
]);

type Columns = { part: number; description: number; quantity: number };
type ParseResult =
  | { lines: BomLine[] }
  | { error: 'empty' | 'limit' | 'format' }
  | { error: 'item' | 'quantity'; row: number };

function headerColumns(row: string[]): Columns | null {
  const keys = row.map((value) => normalize(value).replace(/[^a-z#]/g, ''));
  const part = keys.findIndex((key) => PART_HEADERS.has(key));
  // Prefer a description over a second item/name/value column.
  const explicit = keys.indexOf('description');
  const description =
    explicit === -1 ? keys.findIndex((key) => DESCRIPTION_HEADERS.has(key)) : explicit;
  const quantity = keys.findIndex((key) => QUANTITY_HEADERS.has(key));
  return part !== -1 || description !== -1 ? { part, description, quantity } : null;
}

function quantityOf(value: string): number | null {
  const text = normalize(value);
  if (!text) return 1;
  const clean = text.replace(/,/g, '');
  if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,3})?$/.test(text)) return null;
  const parsed = BomQuantity.safeParse(Number(clean));
  return parsed.success ? parsed.data : null;
}

export function parseBom(raw: string): ParseResult {
  if (raw.length > BOM_MAX_PASTE) return { error: 'limit' };
  const text = raw.replace(/^\uFEFF/, '');
  if (!text.trim()) return { error: 'empty' };

  const tabular =
    text
      .split(/\r\n|\r|\n/)
      .find((line) => line.trim())
      ?.includes('\t') ?? false;
  const parsed = Papa.parse<string[]>(text, {
    delimiter: tabular ? '\t' : ',',
    skipEmptyLines: 'greedy',
  });
  const first = parsed.data[0] ?? [];
  const headers = headerColumns(first);
  const csv =
    headers !== null ||
    (first.length >= 2 &&
      first.length <= 3 &&
      parsed.data.every(
        (row) =>
          row.length === first.length &&
          Boolean(row.at(-1)?.trim()) &&
          quantityOf(row.at(-1) ?? '') !== null,
      ));
  const delimited = tabular || csv;
  if (delimited && parsed.errors.length) return { error: 'format' };

  const rows = delimited
    ? parsed.data
    : text
        .split(/\r\n|\r|\n/)
        .filter((row) => row.trim())
        .map((row) => [row]);
  const data = headers ? rows.slice(1) : rows;
  if (data.length === 0) return { error: 'empty' };
  if (data.length > BOM_MAX_LINES) return { error: 'limit' };

  const lines: BomLine[] = [];
  for (const [index, cells] of data.entries()) {
    const row = index + (headers ? 2 : 1);
    if (!headers && cells.length > 3) return { error: 'format' };
    const columns =
      headers ??
      (cells.length === 3
        ? { part: 0, description: 1, quantity: 2 }
        : { part: -1, description: 0, quantity: 1 });
    const partNumber = cells[columns.part]?.trim();
    const description = cells[columns.description]?.trim();
    const quantity = quantityOf(cells[columns.quantity]?.trim() ?? '');
    if (quantity === null) return { error: 'quantity', row };
    const line = BomLineSchema.safeParse({
      ...(partNumber ? { partNumber } : {}),
      ...(description ? { description } : {}),
      quantity,
    });
    if (!line.success) return { error: 'item', row };
    lines.push(line.data);
  }
  return { lines };
}
