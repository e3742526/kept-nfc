import { COMPACT_THERMAL_STOCK, defaultPrinterProfile, thermalGeometry } from '@kept/shared';
import { type Encode, qrMatrix } from '../qr';
import {
  DEFAULT_THERMAL_OPTIONS,
  type DotPage,
  labelPayload,
  printableText,
  qrInk,
  type ThermalContent,
  type ThermalDocument,
  ThermalFitError,
} from './document';

export const RECORD_TEMPLATE_STOCKS = [
  'thermal_4x6in',
  'thermal_2x1in',
  COMPACT_THERMAL_STOCK,
] as const;
export type RecordTemplateStock = (typeof RECORD_TEMPLATE_STOCKS)[number];
export type RecordTemplatePurpose = 'temporary' | 'fixture';
export type RecordTemplateSource = { kind: 'thing' | 'place'; label: ThermalContent };

function drawChecklist(
  page: DotPage,
  x: number,
  y: number,
  size: number,
  checks: { nfc: boolean; uhf: boolean },
) {
  const stroke = Math.max(1, Math.floor(size / 12));
  const gap = Math.ceil(size * 0.35);
  for (const [caption, checked] of [
    ['NFC', checks.nfc],
    ['UHF', checks.uhf],
  ] as const) {
    page.ink.push(
      { x, y, w: size, h: stroke },
      { x, y: y + size - stroke, w: size, h: stroke },
      { x, y, w: stroke, h: size },
      { x: x + size - stroke, y, w: stroke, h: size },
    );
    if (checked) {
      const elbow = Math.round(size * 0.18);
      const mark = Math.round(size * 0.55);
      for (let i = 0; i < mark; i++) {
        page.ink.push({
          x: x + Math.round(size * 0.22) + i,
          y: y + Math.round(size * 0.5) + (i <= elbow ? i : 2 * elbow - i),
          w: stroke,
          h: stroke,
        });
      }
    }
    page.text.push({ value: caption, x: x + size + gap, y: y + Math.round(size * 0.85), size });
    x += Math.ceil(size * 2.8) + 3 * gap;
  }
}

/** Preset record labels use one design for the on-screen preview and the exported PDF. */
export function recordTemplateDocument(
  stock: RecordTemplateStock,
  label: ThermalContent,
  settings: { purpose: RecordTemplatePurpose; caption: string; nfc: boolean; uhf: boolean },
  encode: Encode,
): { doc: ThermalDocument; compactQr: boolean } {
  const { pages, ...geometry } = thermalGeometry(stock, 'single', defaultPrinterProfile(), 1);
  const box = pages[0]?.[0]?.ink;
  if (!box) throw new ThermalFitError('settings');
  const dots = (mm: number) => Math.round((mm * geometry.dpi) / 25.4);
  const pts = (pt: number) => Math.ceil((pt * geometry.dpi) / 72);
  const small = stock !== 'thermal_4x6in';
  const temporary = settings.purpose === 'temporary';
  const inset = small ? 0 : dots(5);
  const top = box.y + inset;
  const bottom = box.y + box.h - inset;
  const gap = dots(small ? 1.25 : 4);
  const qrLimit = Math.min(box.h, dots(small ? 18 : 62));
  let matrix = qrMatrix(encode, label.url);
  const minimumModule = Math.max(3, Math.ceil((geometry.dpi * 0.3) / 25.4));
  const compactQr = Math.floor(qrLimit / matrix.length) < minimumModule;
  if (compactQr)
    matrix = qrMatrix(encode, labelPayload(label, { ...DEFAULT_THERMAL_OPTIONS, payload: 'app' }));
  const module = Math.floor(qrLimit / matrix.length);
  if (module < minimumModule) throw new ThermalFitError('qr');
  const qrSize = module * matrix.length;
  const qrX = small ? box.x : box.x + Math.floor((box.w - qrSize) / 2);
  const x = small ? qrX + qrSize + gap : box.x + inset;
  const width = box.x + box.w - inset - x;
  const page: DotPage = { ink: [], text: [] };

  let y = top;
  const text = (value: string | undefined, size: number, bold = false) => {
    const fitted =
      value &&
      printableText(value)
        .slice(0, Math.floor(width / (size * 0.6)))
        .trimEnd();
    if (!fitted) return;
    y += size;
    page.text.push({ value: fitted, x, y, size, bold });
    y += dots(small ? 0.35 : 1.7);
  };
  text(settings.caption, pts(small ? 5 : 10), true);
  text(label.name, pts(small ? 8 : 24), true);
  if (label.location !== label.name) text(label.location, pts(small ? 6 : 13));
  if (!small) text(label.contents, pts(12));
  const identifierSize = Math.min(
    pts(small ? 8 : 16),
    Math.floor(width / (label.identifier.length * 0.6)),
  );
  if (identifierSize < pts(6) || !/^[A-Z0-9-]{1,32}$/.test(label.identifier))
    throw new ThermalFitError('identifier');
  y += identifierSize;
  page.text.push({ value: label.identifier, x, y, size: identifierSize, bold: true });

  const qrY = small ? box.y + Math.floor((box.h - qrSize) / 2) : y + gap;
  qrInk(page.ink, matrix, qrX, qrY, module);
  const checkSize = pts(small ? 5 : 10);
  const checklistY = small ? bottom - checkSize - (temporary ? dots(3.25) : 0) : qrY + qrSize + gap;
  drawChecklist(page, x, checklistY, checkSize, settings);
  if (temporary) {
    const lineSpacing = dots(small ? 2.8 : 7);
    for (let row = 1; row <= (small ? 1 : 3); row++) {
      const lineY = checklistY + checkSize + row * lineSpacing;
      if (lineY < bottom) page.ink.push({ x, y: lineY, w: width, h: Math.max(1, dots(0.18)) });
    }
  }

  return { doc: { ...geometry, pages: [page] }, compactQr };
}
