// @vitest-environment node
import { readFileSync, writeFileSync } from 'node:fs';
import { defaultPrinterProfile, MICRO_THERMAL_STOCK, type PrinterProfile } from '@kept/shared';
import { encode } from 'uqr';
import { expect, it } from 'vitest';
import {
  calibrationDocument,
  DEFAULT_THERMAL_OPTIONS,
  type ThermalContent,
  type ThermalOptions,
  thermalDocument,
} from './document';
import { nativeThermalDocument } from './native';
import { niimbotJob, niimbotProfile } from './niimbot';

/**
 * The Swift renderer (apps/ios/NativeStore, KeptPrintKit) is tested against these exact bridge
 * payloads. Regenerate with UPDATE_PRINT_FIXTURES=1 after a deliberate layout change.
 */
const fixtures = new URL(
  '../../../../../ios/NativeStore/Tests/KeptPrintKitTests/Fixtures/',
  import.meta.url,
);
const device = { id: '075A6BA9-D3C0-4D44-B28D-466C4DB21040', name: 'B1 Pro' };
const url = (code: string) => `https://labels.example.org/l/${code}-010203040506`;

type Case = {
  name: string;
  stock: string;
  layout?: 'single' | 'cut_2x2';
  profile: PrinterProfile;
  options?: Partial<ThermalOptions>;
  labels: ThermalContent[];
  niimbot?: boolean;
  calibrationUrl?: string;
  code128?: string;
};

const cases: Case[] = [
  {
    name: 'b1pro-50x20-drawer',
    stock: 'thermal_50x20',
    profile: niimbotProfile(device, 'thermal_50x20'),
    options: { template: 'drawer', workshopIcon: 'BIT' },
    labels: [
      {
        identifier: 'TMP-OILZ-9999',
        url: url('TMP-OILZ-9999'),
        drawerContents: 'Phillips bits',
        nfc: 'verified',
      },
    ],
    niimbot: true,
  },
  {
    name: 'b1pro-50x20-two-labels',
    stock: 'thermal_50x20',
    profile: niimbotProfile(device, 'thermal_50x20'),
    labels: [
      { identifier: 'TOL-A09Z-0001', url: url('TOL-A09Z-0001'), name: 'Hammer', uhf: true },
      {
        identifier: 'TOL-A09Z-0002',
        url: url('TOL-A09Z-0002'),
        name: 'Level',
        notes: '24 inch magnetic',
      },
    ],
    niimbot: true,
  },
  {
    name: 'b1pro-2x1-calibration',
    stock: 'thermal_2x1in',
    profile: niimbotProfile(device, 'thermal_2x1in'),
    labels: [],
    calibrationUrl: 'https://example.org/calibration',
    niimbot: true,
  },
  {
    name: 'cups-4x6-code128-203',
    stock: 'thermal_4x6in',
    profile: { ...defaultPrinterProfile(), stock: 'thermal_4x6in' },
    options: { showBarcode: true },
    labels: [
      {
        identifier: 'BIN-A09Z-0042',
        url: url('BIN-A09Z-0042'),
        name: 'Garage shelf',
        location: 'Garage',
        barcode: '036000291452',
      },
    ],
    code128: '036000291452',
  },
  {
    name: 'cups-4x6-cut-2x2-300',
    stock: 'thermal_4x6in',
    layout: 'cut_2x2',
    profile: { ...defaultPrinterProfile(), stock: 'thermal_4x6in', dpi: 300 },
    labels: Array.from({ length: 6 }, (_, index) => {
      const identifier = `TMP-A09Z-000${index + 1}`;
      return { identifier, url: url(identifier), name: `Box ${index + 1}` };
    }),
  },
  {
    name: 'micro-30x20-203',
    stock: MICRO_THERMAL_STOCK,
    profile: { ...defaultPrinterProfile(), stock: MICRO_THERMAL_STOCK },
    labels: [{ identifier: 'TMP-A09Z-0007', url: url('TMP-A09Z-0007'), name: 'Cables' }],
  },
];

it.each(cases)('keeps the $name native fixture in step with the layout', (entry) => {
  const doc = entry.calibrationUrl
    ? calibrationDocument(entry.stock, entry.profile, entry.calibrationUrl, encode)
    : thermalDocument(
        entry.stock,
        entry.layout ?? 'single',
        entry.profile,
        { ...DEFAULT_THERMAL_OPTIONS, ...entry.options },
        entry.labels,
        encode,
      );
  const fixture = {
    qr: entry.calibrationUrl ? [entry.calibrationUrl] : entry.labels.map((label) => label.url),
    ...(entry.code128 ? { code128: entry.code128 } : {}),
    document: nativeThermalDocument(doc),
    ...(entry.niimbot ? { niimbot: niimbotJob(entry.stock, doc, 1, doc.pages.length, 1, 3) } : {}),
  };
  const file = new URL(`${entry.name}.json`, fixtures);
  const text = `${JSON.stringify(fixture)}\n`;
  if (process.env.UPDATE_PRINT_FIXTURES) writeFileSync(file, text);
  expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual(JSON.parse(text));
});
