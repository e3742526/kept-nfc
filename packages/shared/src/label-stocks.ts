/**
 * Label stock (D44, D97, D175, D185). Labels are print-styled HTML with `@page` sizes,
 * one sheet per stock, and PNGs made on the phone. All sizes are millimetres; x and y are from
 * the page's physical top-left corner, whatever the reading direction, because the sheet is.
 *
 * The sheet margins and gaps were not checked against a maker's template: they are the common
 * layouts for these sizes, chosen so the cells add up to the page, and they vary a little
 * between makers. The device checklist prints a test sheet on real stock before release.
 * `letter_30_67x25` follows the Avery 5160 layout (1" × 2⅝", 3 × 10). `letter_20_2x2in` follows
 * the OL330 layout (2" squares, 4 × 5, ¼" margins, ⅛" between rows, none between columns), taken
 * from a sheet laid out for that stock.
 *
 * Label-maker tape (#303: Brother TZe and the like, 9, 12, 18 and 24 mm wide) is continuous: each
 * label is its own page, the tape's width tall and a fixed length long, so every label of a batch
 * is cut the same. On tape the code is the label: set large, the name beside or under it, and a
 * QR only where the tape is wide enough for one to scan (18 mm and up). The lengths fit a code
 * and a short name; the printable band (three quarters of narrow tape, 18 mm of 24 mm tape, as an
 * 18 mm print head prints) is the layout's guess, checked on real tape like the sheets.
 */

import type { Names } from './builtin-types.js';

export type LabelStock = {
  readonly key: string;
  readonly names: Names;
  readonly page: { readonly w: number; readonly h: number };
  readonly cols: number;
  readonly rows: number;
  readonly cell: { readonly w: number; readonly h: number };
  readonly gap: { readonly x: number; readonly y: number };
  readonly margin: { readonly top: number; readonly left: number };
  /**
   * `compact`: the QR and the code only, for labels too small for a name. `tape`: label-maker
   * tape, the code large and the name, a QR only where `qr` says. `code`: the short ID alone, on a
   * label too small for a QR to scan (#389; label-templates.ts `contentForCell`).
   */
  readonly content: 'full' | 'compact' | 'tape' | 'code';
  /** False on tape too narrow for a QR, and on a `code` label; every other stock prints one. */
  readonly qr?: boolean;
  /**
   * `stacked`: the QR on top and the code (and name) under it, for square and near-square labels
   * whose QR beside a 13-character numbered-label code would leave the code too small to read.
   * `ruled`: a write-in label: the code and the QR across the top, the QR at the end, and lines
   * to write the contents on below them. Otherwise the QR is beside the text.
   */
  readonly arrange?: 'stacked' | 'ruled';
};

const roll = (key: string, w: number, h: number, en: string, ar: string): LabelStock => ({
  key,
  names: { en, ar },
  page: { w, h },
  cols: 1,
  rows: 1,
  cell: { w, h },
  gap: { x: 0, y: 0 },
  margin: { top: 0, left: 0 },
  content: 'full',
});

/** Direct-thermal rolls in inches, QR on top (`arrange: 'stacked'`), for small items, bins and
 * the 20 × 10 mm NFC inlays stuck under a label. Each label is its own page, so the size is the
 * label: no sheet geometry to get wrong. */
const inchRoll = (
  key: string,
  wIn: number,
  hIn: number,
  content: 'full' | 'compact',
  en: string,
  ar: string,
): LabelStock => ({
  ...roll(key, Math.round(wIn * 254) / 10, Math.round(hIn * 254) / 10, en, ar),
  content,
  arrange: 'stacked',
});

/** Tape `width` mm wide, cut `length` mm long a label. */
const tape = (width: number, length: number, qr: boolean): LabelStock => ({
  key: `tape_${width}`,
  names: { en: `Tape ${width} mm`, ar: `شريط ${width} مم` },
  page: { w: length, h: width },
  cols: 1,
  rows: 1,
  cell: { w: length, h: width },
  gap: { x: 0, y: 0 },
  margin: { top: 0, left: 0 },
  content: 'tape',
  qr,
});

/** US Letter cut sheets with room to write beside each QR. */
const letterWritable = (cols: number, rows: number): LabelStock => ({
  key: `letter_writable_${cols * rows}`,
  names: {
    en: `Letter, ${cols * rows} writable labels`,
    ar: `Letter، ‏${cols * rows} ملصقًا للكتابة`,
  },
  page: { w: 215.9, h: 279.4 },
  cols,
  rows,
  cell: { w: 190.5 / cols, h: 254 / rows },
  gap: { x: 0, y: 0 },
  margin: { top: 12.7, left: 12.7 },
  content: 'full',
});

export const COMPACT_THERMAL_STOCK = 'thermal_50x20';
export const MICRO_THERMAL_STOCK = 'thermal_30_48x20_32';
export const SQUARE_THERMAL_STOCK = 'thermal_2x2in';

const SQUARE_ROLL = inchRoll(
  SQUARE_THERMAL_STOCK,
  2,
  2,
  'full',
  'Square 2 × 2 in',
  'مربع 2 × 2 بوصة',
);

const THERMAL_ONLY_STOCKS = [
  roll(COMPACT_THERMAL_STOCK, 50, 20, 'Compact Thermal — 50 × 20 mm', 'حراري مدمج — ٥٠ × ٢٠ مم'),
  roll(
    MICRO_THERMAL_STOCK,
    30.48,
    20.32,
    'Micro Thermal 1.2 × 0.8 in',
    'حراري صغير 1.2 × 0.8 بوصة',
  ),
  roll('thermal_4x6in', 101.6, 152.4, 'Large · 4 × 6 in', 'كبير · 4 × 6 بوصات'),
  roll(
    'thermal_1_75x0_75in',
    44.45,
    19.05,
    'Micro · 1.75 × 0.75 in',
    'صغير جدًا · 1.75 × 0.75 بوصة',
  ),
  roll('thermal_2x1in', 50.8, 25.4, 'Small · 2 × 1 in', 'صغير · 2 × 1 بوصة'),
] as const;

// These rolls also occur in older label batches without thermal rendering settings.
const LEGACY_THERMAL_ROLLS = [
  roll('thermal_50x30', 50, 30, 'Thermal 50 × 30 mm', 'حراري 50 × 30 مم'),
  roll('thermal_40x30', 40, 30, 'Thermal 40 × 30 mm', 'حراري 40 × 30 مم'),
] as const;

const METRIC_THERMAL_ROLLS = [
  roll('thermal_40x20', 40, 20, 'Thermal 40 × 20 mm', 'حراري 40 × 20 مم'),
  roll('thermal_30x20', 30, 20, 'Thermal 30 × 20 mm', 'حراري 30 × 20 مم'),
  roll('thermal_50x50', 50, 50, 'Thermal 50 × 50 mm', 'حراري 50 × 50 مم'),
] as const;

export const THERMAL_LABEL_STOCKS = [
  ...THERMAL_ONLY_STOCKS,
  ...LEGACY_THERMAL_ROLLS,
  ...METRIC_THERMAL_ROLLS,
  SQUARE_ROLL,
] as const;

export function isThermalLabelStock(key: string): boolean {
  return THERMAL_LABEL_STOCKS.some((stock) => stock.key === key);
}

// Preserve the original label builder for earlier roll batches without print settings.
export function usesThermalLabelEditor(key: string, hasPrintSettings = false): boolean {
  return (
    isThermalLabelStock(key) &&
    (hasPrintSettings ||
      (key !== SQUARE_THERMAL_STOCK && !LEGACY_THERMAL_ROLLS.some((stock) => stock.key === key)))
  );
}

export const LABEL_STOCKS: readonly LabelStock[] = Object.freeze([
  ...THERMAL_ONLY_STOCKS,
  ...LEGACY_THERMAL_ROLLS,
  ...METRIC_THERMAL_ROLLS,
  roll('thermal_62x29', 62, 29, 'Brother 62 × 29 mm', 'براذر 62 × 29 مم'),
  inchRoll('thermal_1x1in', 1, 1, 'compact', 'Micro 1 × 1 in', 'صغير جدًا 1 × 1 بوصة'),
  inchRoll('thermal_1_5x1in', 1.5, 1, 'compact', 'Compact 1.5 × 1 in', 'مدمج 1.5 × 1 بوصة'),
  inchRoll('thermal_1_5x1_5in', 1.5, 1.5, 'full', 'Medium 1.5 × 1.5 in', 'متوسط 1.5 × 1.5 بوصة'),
  SQUARE_ROLL,
  tape(9, 40, false),
  tape(12, 50, false),
  tape(18, 50, true),
  tape(24, 60, true),
  {
    key: 'a4_24_70x37',
    names: { en: 'A4, 24 labels (70 × 37 mm)', ar: 'A4، ‏24 ملصقًا (70 × 37 مم)' },
    page: { w: 210, h: 297 },
    cols: 3,
    rows: 8,
    cell: { w: 70, h: 37 },
    gap: { x: 0, y: 0 },
    margin: { top: 0.5, left: 0 },
    content: 'full',
  },
  {
    key: 'a4_65_38x21',
    names: { en: 'A4, 65 labels (38 × 21 mm)', ar: 'A4، ‏65 ملصقًا (38 × 21 مم)' },
    page: { w: 210, h: 297 },
    cols: 5,
    rows: 13,
    cell: { w: 38.1, h: 21.2 },
    gap: { x: 2.5, y: 0 },
    margin: { top: 10.7, left: 4.75 },
    content: 'compact',
  },
  {
    key: 'letter_30_67x25',
    names: { en: 'Letter, 30 labels (Avery 5160)', ar: 'Letter، ‏30 ملصقًا (Avery 5160)' },
    page: { w: 215.9, h: 279.4 },
    cols: 3,
    rows: 10,
    cell: { w: 66.675, h: 25.4 },
    gap: { x: 3.175, y: 0 },
    margin: { top: 12.7, left: 4.7625 },
    content: 'full',
  },
  {
    key: 'letter_20_2x2in',
    names: {
      en: 'Letter, 20 write-in labels (OL330, 2 × 2 in)',
      ar: 'Letter، ‏20 ملصقًا للكتابة (OL330، ‏2 × 2 بوصة)',
    },
    page: { w: 215.9, h: 279.4 },
    cols: 4,
    rows: 5,
    cell: { w: 50.8, h: 50.8 },
    gap: { x: 0, y: 3.175 },
    margin: { top: 6.35, left: 6.35 },
    content: 'full',
    arrange: 'ruled',
  },
  letterWritable(2, 4),
  letterWritable(2, 6),
  letterWritable(3, 8),
]);

export function labelStock(key: string): LabelStock {
  const stock = LABEL_STOCKS.find((s) => s.key === key);
  if (!stock) throw new RangeError(`unknown label stock "${key}"`);
  return stock;
}

/** A sheet has several labels per page; a roll has one, and no start cell. */
export function isSheet(stock: LabelStock): boolean {
  return stock.cols * stock.rows > 1;
}

/** QR on top, text under it (square and near-square labels). */
export function isStacked(stock: LabelStock): boolean {
  return stock.arrange === 'stacked';
}

/** A write-in label: the code and QR across the top, lines to write on under them. */
export function isRuled(stock: LabelStock): boolean {
  return stock.arrange === 'ruled';
}

/** Label-maker tape: a roll whose label is the code, set large. */
export function isTape(stock: LabelStock): boolean {
  return stock.content === 'tape';
}

/** Whether a label on this stock carries a QR (narrow tape doesn't: the printed code is read). */
export function hasQr(stock: LabelStock): boolean {
  return stock.qr !== false && stock.content !== 'code';
}

export type LabelCell = {
  /** 0-based page. */
  page: number;
  /** 0-based cell on the page, row by row. */
  cell: number;
  col: number;
  row: number;
  /** The cell's top-left corner, mm from the page's top-left. */
  x: number;
  y: number;
};

/**
 * Where `count` labels go. `startCell` is 1-based, as the grid picker shows it (D175), and
 * applies to sheets only: on a part-used sheet the cells before it stay empty on the first
 * page. On a roll every label is its own page.
 */
export function cellsFor(
  stock: LabelStock,
  count: number,
  startCell = 1,
): { pages: number; cells: LabelCell[] } {
  const perPage = stock.cols * stock.rows;
  const sheet = perPage > 1;
  if (sheet && (!Number.isInteger(startCell) || startCell < 1 || startCell > perPage)) {
    throw new RangeError(`start cell must be 1–${perPage}, got ${startCell}`);
  }
  const offset = sheet ? startCell - 1 : 0;
  const cells: LabelCell[] = [];
  for (let i = 0; i < count; i++) {
    const n = offset + i;
    const page = Math.floor(n / perPage);
    const cell = n % perPage;
    const row = Math.floor(cell / stock.cols);
    const col = cell % stock.cols;
    cells.push({
      page,
      cell,
      col,
      row,
      x: stock.margin.left + col * (stock.cell.w + stock.gap.x),
      y: stock.margin.top + row * (stock.cell.h + stock.gap.y),
    });
  }
  return { pages: count === 0 ? 0 : (cells[cells.length - 1] as LabelCell).page + 1, cells };
}
