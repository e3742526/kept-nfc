import { describe, expect, it } from 'vitest';
import { type BomInventoryItem, matchBom } from './bom.js';

const item = (
  id: string,
  name: string,
  fields: Partial<BomInventoryItem> = {},
): BomInventoryItem => ({
  id,
  name,
  model: null,
  barcode: null,
  shortCode: null,
  aliases: {},
  quantity: 1,
  ...fields,
});

describe('BOM matching', () => {
  it('adds exact stock across bins and gives an explicit identifier priority over a name', () => {
    const result = matchBom(
      [
        { description: 'M3 screw', quantity: 2 },
        { partNumber: ' A-001 ', description: 'Fastener', quantity: 4 },
        { partNumber: 'a-001', quantity: 1 },
      ],
      [
        item('a', 'M3 screw', { model: 'A-001', quantity: 3 }),
        item('b', 'M3 screw', { model: 'A-001', quantity: 1.5 }),
      ],
    );
    expect(result.map(({ status, available, shortage }) => [status, available, shortage])).toEqual([
      ['short', 0, 2],
      ['covered', 4.5, 0],
      ['short', 0.5, 0.5],
    ]);
  });

  it('counts a specific stock record before a model shared by multiple records', () => {
    const result = matchBom(
      [
        { partNumber: 'M-1', quantity: 1 },
        { partNumber: '7KQ4MZ', quantity: 1 },
      ],
      [
        item('a', 'Bracket', { model: 'M-1', shortCode: '7KQ4MZ' }),
        item('b', 'Bracket', { model: 'M-1' }),
      ],
    );
    expect(result.map(({ status }) => status)).toEqual(['covered', 'covered']);
  });

  it('reallocates fractional stock when an identifier overlaps a narrower name, in either row order', () => {
    const lines = [
      { partNumber: 'M-1', quantity: 0.75 },
      { description: 'Shared fastener', quantity: 1.5 },
    ];
    const stock = [
      item('shared', 'Shared fastener', { model: 'M-1', quantity: 1.5 }),
      item('workshop', 'Workshop fastener', { model: 'M-1', quantity: 0.75 }),
    ];
    for (const order of [lines, [...lines].reverse()]) {
      expect(matchBom(order, stock).map(({ status }) => status)).toEqual(['covered', 'covered']);
    }
  });

  it('can shift prior allocations along more than one overlapping match', () => {
    const result = matchBom(
      [
        { partNumber: 'A', quantity: 1 },
        { partNumber: 'B', quantity: 1 },
        { description: 'Narrow', quantity: 1 },
      ],
      [
        item('1', 'Narrow', { model: 'A' }),
        item('2', 'Other', { model: null, barcode: 'A', shortCode: 'B' }),
        item('3', 'Spare', { model: 'B' }),
      ],
    );
    expect(result.map(({ status }) => status)).toEqual(['covered', 'covered', 'covered']);
  });

  it('labels a fuzzy result when the posting-list budget is exhausted and still resolves exact stock', () => {
    const stock = Array.from({ length: 5 }, (_, i) => item(String(i), 'Common red steel screw'));
    const [limited, exact] = matchBom(
      [
        { description: 'Common red steel bolt', quantity: 1 },
        { description: 'Common red steel screw', quantity: 1 },
      ],
      stock,
      { fuzzyBudget: 10 },
    );
    expect(limited).toMatchObject({ status: 'review', shortage: null, limited: true });
    expect(exact).toMatchObject({ status: 'covered' });
  });

  it('recognizes barcodes and short IDs without dropping leading zeros or punctuation', () => {
    const result = matchBom(
      [
        { partNumber: '00123', quantity: 1 },
        { partNumber: 'sk0001', quantity: 1 },
        { partNumber: '123', quantity: 1 },
        { partNumber: 'AB12', quantity: 1 },
      ],
      [
        item('a', 'Connector', { barcode: '00123' }),
        item('b', 'Cable', { shortCode: 'SK0001', model: 'AB-12' }),
      ],
    );
    expect(result.map(({ status }) => status)).toEqual([
      'covered',
      'covered',
      'missing',
      'missing',
    ]);
  });

  it('keeps conflicting variants, aliases, close descriptions and unverified part numbers up for review', () => {
    const result = matchBom(
      [
        { description: 'Hex screw', quantity: 1 },
        { description: 'L-key', quantity: 1 },
        { description: 'Silicone red wire', quantity: 1 },
        { partNumber: 'OTHER', description: 'Red silicone wire', quantity: 1 },
        { description: '4.7 kΩ resistor', quantity: 1 },
      ],
      [
        item('a', 'Hex screw', { model: 'M3' }),
        item('b', 'Hex screw', { model: 'M5' }),
        item('c', 'Allen wrench', { aliases: { en: ['L-key'] } }),
        item('d', 'Red silicone wire'),
        item('e', '47 kΩ resistor'),
      ],
    );
    expect(result.map(({ status, available }) => [status, available])).toEqual([
      ['review', 0],
      ['review', 0],
      ['review', 0],
      ['review', 0],
      ['missing', 0],
    ]);
    expect(result[3]?.candidates[0]?.item.id).toBe('d');
  });

  it('shows the records that still have stock for later BOM rows', () => {
    const parts = Array.from({ length: 6 }, (_, i) => item(String(i), 'Washer'));
    const result = matchBom(
      [
        { description: 'Washer', quantity: 5 },
        { description: 'Washer', quantity: 1 },
      ],
      parts,
    );
    expect(result[1]?.candidates[0]).toMatchObject({ item: { id: '5' }, available: 1 });
  });

  it('counts stock across every matching record even when only five are previewed', () => {
    const parts = Array.from({ length: 7 }, (_, i) => item(String(i), 'Washer', { quantity: i }));
    const [result] = matchBom([{ description: 'Washer', quantity: 20 }], parts);
    expect(result).toMatchObject({ status: 'covered', available: 21, matchCount: 7 });
    expect(result?.candidates.map(({ item }) => item.quantity)).toEqual([6, 5, 4, 3, 2]);
  });
});
