import { encode } from 'uqr';
import { expect, it, vi } from 'vitest';
import { recordTemplateDocument } from './record-template-document';

const label = {
  identifier: 'BOX-A09Z-0001',
  url: 'https://labels.example.org/l/BOX-A09Z-0001-010203040506',
  name: 'Cordless drill',
  location: 'Garage',
  nfc: 'verified',
  uhf: true,
} as const;
const empty = { purpose: 'fixture', caption: 'Permanent fixture', nfc: false, uhf: false } as const;

it.each([
  ['thermal_4x6in', 101.6, 152.4],
  ['thermal_2x1in', 50.8, 25.4],
  ['thermal_50x20', 50, 20],
] as const)(
  'draws a real record QR, full identifier and optional check marks on %s',
  (stock, w, h) => {
    const encoder = vi.fn(encode);
    const { doc, compactQr } = recordTemplateDocument(stock, label, empty, encoder);
    expect(doc.mm).toEqual({ w, h });
    expect(compactQr).toBe(false);
    expect(encoder).toHaveBeenCalledWith(label.url, expect.objectContaining({ border: 4 }));
    const page = doc.pages[0];
    if (!page) throw new Error('Missing preview page');
    expect(page.text.map(({ value }) => value)).toEqual([
      'Permanent fixture',
      'Cordless drill',
      'Garage',
      label.identifier,
      'NFC',
      'UHF',
    ]);
    expect(page.ink.length).toBeGreaterThan(100);
    for (const { x, y, w, h } of page.ink) {
      expect(x).toBeGreaterThanOrEqual(0);
      expect(y).toBeGreaterThanOrEqual(0);
      expect(x + w).toBeLessThanOrEqual(doc.dots.w);
      expect(y + h).toBeLessThanOrEqual(doc.dots.h);
    }
    const checked = recordTemplateDocument(
      stock,
      label,
      { ...empty, nfc: true, uhf: true },
      encode,
    );
    expect(checked.doc.pages[0]?.ink.length).toBeGreaterThan(page.ink.length);
    const temporary = recordTemplateDocument(
      stock,
      label,
      { ...empty, purpose: 'temporary', caption: 'Temporary' },
      encode,
    );
    expect(temporary.doc.pages[0]?.text[0]?.value).toBe('Temporary');
    expect(temporary.doc.pages[0]?.ink.length).toBeGreaterThan(page.ink.length);
  },
);

it('switches to the guarded SheepKeep payload when a long URL is too dense', () => {
  const encoder = vi.fn(encode);
  const url = `https://${'long-label-hostname.'.repeat(9)}example.org/l/BOX-A09Z-0001-010203040506`;
  expect(recordTemplateDocument('thermal_50x20', { ...label, url }, empty, encoder).compactQr).toBe(
    true,
  );
  expect(encoder.mock.calls.map(([payload]) => payload)).toEqual([
    url,
    'BOX-A09Z-0001-010203040506',
  ]);
});
