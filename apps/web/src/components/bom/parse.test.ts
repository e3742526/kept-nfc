import { describe, expect, it } from 'vitest';
import { parseBom } from './parse';

describe('paste a BOM', () => {
  it('reads spreadsheet columns by header and preserves identifier formatting', () => {
    expect(
      parseBom('Reference\tQty\tDescription\tPart No.\r\nR1, R2\t2\t10 kΩ resistor\t00042'),
    ).toEqual({
      lines: [{ partNumber: '00042', description: '10 kΩ resistor', quantity: 2 }],
    });
  });

  it('reads quoted CSV containing commas and line breaks', () => {
    expect(parseBom('MPN,Description,Quantity\nA-101,"Wire, red\nPVC",1.25')).toEqual({
      lines: [{ partNumber: 'A-101', description: 'Wire, red\nPVC', quantity: 1.25 }],
    });
  });

  it('reads plain descriptions and headerless spreadsheet rows', () => {
    expect(parseBom('HDMI cable, 2 m\nM3 screw')).toEqual({
      lines: [
        { description: 'HDMI cable, 2 m', quantity: 1 },
        { description: 'M3 screw', quantity: 1 },
      ],
    });
    expect(parseBom('A-101\tRed wire\t2\nA-102\tBlue wire\t')).toEqual({
      lines: [
        { partNumber: 'A-101', description: 'Red wire', quantity: 2 },
        { partNumber: 'A-102', description: 'Blue wire', quantity: 1 },
      ],
    });
  });

  it('flags invalid populated rows instead of silently dropping them', () => {
    expect(parseBom('Description,Qty\nWasher,1\nScrew,-1')).toEqual({ error: 'quantity', row: 3 });
    expect(parseBom('SKU,Qty\n,3')).toEqual({ error: 'item', row: 2 });
    expect(parseBom('SKU,Qty\n"open,3')).toEqual({ error: 'format' });
    expect(parseBom(Array.from({ length: 201 }, () => 'washer').join('\n'))).toEqual({
      error: 'limit',
    });
  });
});
