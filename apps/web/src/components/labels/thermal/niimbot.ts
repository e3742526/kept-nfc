import {
  COMPACT_THERMAL_STOCK,
  defaultPrinterProfile,
  labelStock,
  nominalDots,
  type PrinterProfile,
  printerOnStock,
} from '@kept/shared';
import type { ThermalDocument } from './document';
import { type NativeDotPage, nativeDotPage } from './native';

export const NIIMBOT_MODEL_ID = 4097;
export const NIIMBOT_DPI = 300;
const METRIC_RASTER_WIDTH = 567;
const FULL_RASTER_WIDTH = 576;
const INCH_STOCK = 'thermal_2x1in';
export const NIIMBOT_PAGE_LIMIT = 40;
export const NIIMBOT_COPY_LIMIT = 20;
export const NIIMBOT_STOCKS = [
  COMPACT_THERMAL_STOCK,
  'thermal_40x20',
  'thermal_30x20',
  'thermal_40x30',
  'thermal_50x30',
  'thermal_50x50',
  INCH_STOCK,
] as const;

export type NiimbotDevice = { id: string; name: string };
export type NiimbotIdentity = {
  modelId: number;
  dpi?: number;
  protocolGeneration?: number;
  firmware?: string;
  lidOpen?: boolean;
  paperOut?: boolean;
  rollRecognized?: boolean;
  batteryPercent?: number;
};
export type NiimbotResult = {
  state: 'completed' | 'uncertain' | 'cancelled';
  completed: number;
};
/** The finished dot pages, not pixels: the iPhone rasterizes them at the printer's resolution. */
export type NiimbotJob = {
  width: number;
  height: number;
  pages: NativeDotPage[];
  copies: number;
  density: number;
};
/** Labels the printer's page counter reports as printed so far, out of the job's total. */
export type NiimbotProgress = { completed: number; total: number };
export type NiimbotOutput = {
  discover(showOtherDevices: boolean): Promise<NiimbotDevice[]>;
  identify(deviceId: string): Promise<NiimbotIdentity>;
  print(
    deviceId: string,
    job: NiimbotJob,
    onProgress?: (progress: NiimbotProgress) => void,
  ): Promise<NiimbotResult>;
  cancel(): Promise<void>;
};

export function isNiimbotStock(stock: string): boolean {
  return NIIMBOT_STOCKS.some((candidate) => candidate === stock);
}

function rasterWidthLimit(stock: string): number {
  return stock === INCH_STOCK ? FULL_RASTER_WIDTH : METRIC_RASTER_WIDTH;
}

export function thermalPrinterOnStock(profile: PrinterProfile, stock: string): PrinterProfile {
  const applied = printerOnStock(profile, stock);
  if (applied.adapter !== 'niimbot-b1-pro') return applied;
  // Saved B1 Pro profiles (including per-stock overrides) may still carry the old 50 mm limit.
  return {
    ...applied,
    maxMediaWidth: labelStock(INCH_STOCK).page.w,
    printableWidth: (rasterWidthLimit(stock) * 25.4) / NIIMBOT_DPI,
  };
}

export function niimbotProfile(device: NiimbotDevice, stock: string): PrinterProfile {
  const selectedStock = isNiimbotStock(stock) ? stock : COMPACT_THERMAL_STOCK;
  return thermalPrinterOnStock(
    {
      ...defaultPrinterProfile(),
      id: `niimbot:${device.id}`,
      name: device.name,
      adapter: 'niimbot-b1-pro',
      bluetoothId: device.id,
      stock: selectedStock,
      dpi: NIIMBOT_DPI,
      darkness: 3,
    },
    selectedStock,
  );
}

function rasterSize(stock: string, doc: ThermalDocument) {
  if (
    !isNiimbotStock(stock) ||
    doc.dpi !== NIIMBOT_DPI ||
    doc.grid.cols !== 1 ||
    doc.grid.rows !== 1
  )
    return;
  const page = labelStock(stock).page;
  const dots = nominalDots(page, NIIMBOT_DPI);
  if (doc.mm.w !== page.w || doc.mm.h !== page.h || doc.dots.w !== dots.w || doc.dots.h !== dots.h)
    return;
  return { width: Math.min(rasterWidthLimit(stock), dots.w), height: dots.h };
}

export function fitsNiimbotStock(stock: string, doc: ThermalDocument): boolean {
  const size = rasterSize(stock, doc);
  return (
    !!size &&
    doc.pages.every((page) =>
      page.ink.every(
        ({ x, y, w, h }) => x >= 0 && y >= 0 && x + w <= size.width && y + h <= size.height,
      ),
    )
  );
}

export function niimbotJob(
  stock: string,
  doc: ThermalDocument,
  from: number,
  to: number,
  copies: number,
  density: number,
): NiimbotJob {
  const size = rasterSize(stock, doc);
  if (
    !size ||
    !fitsNiimbotStock(stock, doc) ||
    ![from, to, copies, density].every(Number.isInteger) ||
    from < 1 ||
    from > to ||
    to > doc.pages.length ||
    to - from + 1 > NIIMBOT_PAGE_LIMIT ||
    copies < 1 ||
    copies > NIIMBOT_COPY_LIMIT ||
    density < 1 ||
    density > 5
  )
    throw new RangeError('Niimbot print job');
  return {
    ...size,
    copies,
    density,
    pages: doc.pages.slice(from - 1, to).map(nativeDotPage),
  };
}
