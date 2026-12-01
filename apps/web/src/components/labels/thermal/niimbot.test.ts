// @vitest-environment node
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { defaultPrinterProfile, labelStock, usesThermalLabelEditor } from '@kept/shared';
import { createCanvas } from '@napi-rs/canvas';
import { encode } from 'uqr';
import { expect, it } from 'vitest';
import { prepareZXingModule, readBarcodes } from 'zxing-wasm/reader';
import { DEFAULT_THERMAL_OPTIONS, thermalDocument } from './document';
import { nativeDotPage } from './native';
import { fitsNiimbotStock, NIIMBOT_STOCKS, niimbotJob, niimbotProfile } from './niimbot';

const device = { id: '075A6BA9-D3C0-4D44-B28D-466C4DB21040', name: 'B1 Pro' };
const identifier = 'TMP-OILZ-9999';
const url = `https://labels.example.org/l/${identifier}-010203040506`;

it('sends the finished dot pages for a readable QR inside 567 dots', async () => {
  const stock = 'thermal_50x20';
  const profile = niimbotProfile(device, stock);
  const doc = thermalDocument(
    stock,
    'single',
    profile,
    { ...DEFAULT_THERMAL_OPTIONS, template: 'drawer', workshopIcon: 'BIT' },
    [{ identifier, url, drawerContents: 'Phillips bits', nfc: 'verified' }],
    encode,
  );
  const job = niimbotJob(stock, doc, 1, 1, 2, 3);
  expect(job).toMatchObject({ width: 567, height: 236, copies: 2, density: 3 });
  expect(doc.dots.w).toBe(591);
  // No pixels cross the bridge: the iPhone rasterizes the same pages (KeptPrintKit).
  expect(job.pages).toEqual(doc.pages.slice(0, 1).map(nativeDotPage));
  expect(job.pages[0]?.text.some(({ value }) => value === identifier)).toBe(true);

  // Draw the pages the way the native raster does (ink, then Courier text) to check the QR.
  const canvas = createCanvas(job.width, job.height);
  const context = canvas.getContext('2d');
  context.fillStyle = '#fff';
  context.fillRect(0, 0, job.width, job.height);
  context.fillStyle = '#000';
  for (const { x, y, w, h } of doc.pages[0]?.ink ?? []) context.fillRect(x, y, w, h);
  const resolve = createRequire(import.meta.url).resolve;
  const wasm = readFileSync(resolve('zxing-wasm/reader/zxing_reader.wasm'));
  await prepareZXingModule({
    overrides: { wasmBinary: Uint8Array.from(wasm).buffer },
    fireImmediately: true,
  });
  const image = context.getImageData(0, 0, job.width, job.height);
  expect(await readBarcodes(image as unknown as ImageData, { formats: ['QRCode'] })).toContainEqual(
    expect.objectContaining({ text: url }),
  );
});

it('supports the six metric stocks and the 2 × 1 inch roll', () => {
  expect(NIIMBOT_STOCKS.map((stock) => labelStock(stock).page)).toEqual([
    { w: 50, h: 20 },
    { w: 40, h: 20 },
    { w: 30, h: 20 },
    { w: 40, h: 30 },
    { w: 50, h: 30 },
    { w: 50, h: 50 },
    { w: 50.8, h: 25.4 },
  ]);
  expect(usesThermalLabelEditor('thermal_50x30')).toBe(false);
  expect(usesThermalLabelEditor('thermal_50x30', true)).toBe(true);
  expect(niimbotProfile(device, 'thermal_4x6in').stock).toBe('thermal_50x20');
});

it.each([
  { stock: 'thermal_50x20', width: 567, height: 236 },
  { stock: 'thermal_40x20', width: 472, height: 236 },
  { stock: 'thermal_30x20', width: 354, height: 236 },
  { stock: 'thermal_40x30', width: 472, height: 354 },
  { stock: 'thermal_50x30', width: 567, height: 354 },
  { stock: 'thermal_50x50', width: 567, height: 591 },
  { stock: 'thermal_2x1in', width: 576, height: 300 },
])('submits $stock at $width × $height dots', ({ stock, width, height }) => {
  const doc = thermalDocument(
    stock,
    'single',
    niimbotProfile(device, stock),
    { ...DEFAULT_THERMAL_OPTIONS, payload: 'app' },
    [{ identifier: '7KQ4MZ', url: 'https://labels.example.org/l/7KQ4MZ' }],
    encode,
  );
  expect(niimbotJob(stock, doc, 1, 1, 1, 3)).toMatchObject({ width, height });
});

it('refuses mismatched raster geometry, print ranges and control settings', () => {
  const stock = 'thermal_50x20';
  const labels = [{ identifier, url }];
  const ordinary = thermalDocument(
    stock,
    'single',
    defaultPrinterProfile(),
    DEFAULT_THERMAL_OPTIONS,
    labels,
    encode,
  );
  expect(fitsNiimbotStock(stock, ordinary)).toBe(false);
  const doc = thermalDocument(
    stock,
    'single',
    niimbotProfile(device, stock),
    DEFAULT_THERMAL_OPTIONS,
    labels,
    encode,
  );
  expect(() => niimbotJob(stock, doc, 1, 2, 1, 3)).toThrow(RangeError);
  expect(() => niimbotJob(stock, doc, 1, 1, 1, 8)).toThrow(RangeError);
  expect(() => niimbotJob('thermal_40x20', doc, 1, 1, 1, 3)).toThrow(RangeError);
  expect(
    fitsNiimbotStock(stock, { ...doc, pages: [{ ink: [{ x: 566, y: 0, w: 2, h: 1 }], text: [] }] }),
  ).toBe(false);
});
