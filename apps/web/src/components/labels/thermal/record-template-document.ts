import { COMPACT_THERMAL_STOCK, defaultPrinterProfile, thermalGeometry } from '@kept/shared';
import { type Encode, qrMatrix } from '../qr';
import {
  DEFAULT_THERMAL_OPTIONS,
  type DotPage,
  drawTagChecklist,
  labelPayload,
  printableText,
  qrInk,
  type ThermalContent,
  type ThermalDocument,
  ThermalFitError,
  thermalChecklist,
} from './document';

export const RECORD_TEMPLATE_STOCKS = [
  'thermal_4x6in',
  'thermal_2x1in',
  COMPACT_THERMAL_STOCK,
] as const;
export type RecordTemplateStock = (typeof RECORD_TEMPLATE_STOCKS)[number];
export type RecordTemplatePurpose = 'temporary' | 'fixture';
export type RecordTemplateSource = { kind: 'thing' | 'place'; label: ThermalContent };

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
  const afterContent = small ? y + dots(0.6) : qrY + qrSize + gap;
  const checklistBottom = bottom - (small && temporary ? dots(3.25) : 0);
  const checklist = thermalChecklist(width, checklistBottom - afterContent, geometry.dpi, !small);
  const checkHeight = checklist?.height ?? 0;
  const checklistY = small ? checklistBottom - checkHeight : afterContent;
  drawTagChecklist(page, checklist, x, checklistY, settings);
  if (temporary) {
    const lineSpacing = dots(small ? 2.8 : 7);
    for (let row = 1; row <= (small ? 1 : 3); row++) {
      const lineY = checklistY + checkHeight + row * lineSpacing;
      if (lineY < bottom) page.ink.push({ x, y: lineY, w: width, h: Math.max(1, dots(0.18)) });
    }
  }

  return { doc: { ...geometry, pages: [page] }, compactQr };
}
