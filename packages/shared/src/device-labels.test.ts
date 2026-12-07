import { describe, expect, it, vi } from 'vitest';
import {
  createDeviceLabelBatch,
  deviceLabelCode,
  isDeviceLabel,
  normaliseDeviceLabel,
  parseDeviceLabel,
  randomDeviceBatchId,
  stickerIdentifier,
} from './device-labels.js';
import { parseScan } from './scan.js';

describe('device labels', () => {
  it('preserves the complete base36 alphabet', () => {
    expect(parseDeviceLabel(' tmp-oil0-0001 ')).toEqual({
      code: 'TMP-OIL0-0001',
      prefix: 'TMP',
      batchId: 'OIL0',
      sequence: 1,
    });
    expect(parseDeviceLabel('TMP-0110-0001')?.code).not.toBe('TMP-OIL0-0001');
    expect(parseDeviceLabel('TMP-A09Z-0000')).toBeNull();
    expect(parseDeviceLabel('7KQ4MZ')).toBeNull();
  });
  it('folds typed separators but not base36 letters', () => {
    expect(normaliseDeviceLabel(' bin a09z\u20110001 ')).toBe('BIN-A09Z-0001');
    expect(isDeviceLabel('LOC-OIL1-0001')).toBe(true);
    expect(isDeviceLabel('LOC-OIL1-001')).toBe(false);
  });
  it('prints a stable numbered identifier for every short code and reads it as the same label', () => {
    expect(stickerIdentifier('FAS50X')).toBe('GEN-FAS5-8029');
    for (const code of ['000000', 'FAS50X', '7KQ4MZ', 'ZZZZZZ']) {
      const sticker = stickerIdentifier(code);
      expect(sticker).toMatch(/^GEN-[0-9A-Z]{4}-[0-9]{4}$/);
      expect(parseScan(sticker)).toEqual({ kind: 'kept', code });
      expect(parseScan(`https://labels.example/l/${sticker}`)).toEqual({ kind: 'kept', code });
    }
    expect(stickerIdentifier('TMP-ATOZ-1234-010203040506')).toBe('TMP-ATOZ-1234');
    expect(parseScan('GEN-FAS5-0001')).toEqual({ kind: 'alias', alias: 'GEN-FAS5-0001' });
    expect(parseScan('GEN-FAS5-8029-010203040506')).toEqual({
      kind: 'alias',
      alias: 'GEN-FAS5-8029',
      guard: '010203040506',
    });
  });
  it('validates formatting and bounds', () => {
    expect(deviceLabelCode('TMP', 'A09Z', 1)).toBe('TMP-A09Z-0001');
    expect(() => deviceLabelCode('TMP', 'A09Z', 10000)).toThrow();
    expect(() => deviceLabelCode('TM', 'A09Z', 1)).toThrow();
    expect(randomDeviceBatchId()).toMatch(/^[0-9A-Z]{4}$/);
  });
  it('discards out-of-range bytes and preserves all Base36 symbols', () => {
    const random = vi.spyOn(globalThis.crypto, 'getRandomValues');
    random.mockImplementationOnce((array) => {
      (array as Uint8Array).set([252, 253, 254, 255, 35, 24, 18, 21]);
      return array;
    });
    try {
      expect(randomDeviceBatchId()).toBe('ZOIL');
    } finally {
      random.mockRestore();
    }
  });
  it('creates a consistent manifest with unique sequences and raw QR payloads', () => {
    const batch = createDeviceLabelBatch('TMP', 20, () => false);
    expect(batch.labels).toHaveLength(20);
    expect(batch.labels[0]?.code).toBe(deviceLabelCode('TMP', batch.batchId, 1));
    expect(batch.labels[19]?.code).toBe(deviceLabelCode('TMP', batch.batchId, 20));
    expect(new Set(batch.labels.map((label) => label.code)).size).toBe(20);
    expect(batch.labels.every((label) => label.qrPayload === label.code)).toBe(true);
    expect(() => createDeviceLabelBatch('TMP', 20, () => true)).toThrow();
  });
});
