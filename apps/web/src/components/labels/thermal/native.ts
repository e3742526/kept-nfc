import type { DotPage, ThermalDocument } from './document';

/**
 * A dot page as it crosses the iPhone bridge. Ink is flattened to `[x, y, w, h, x, y, w, h, …]`:
 * a page carries hundreds of QR runs, and one object per rectangle tripled the payload.
 */
export type NativeDotPage = { ink: number[]; text: DotPage['text'] };

/**
 * A thermal document as the iPhone app draws it: the physical page and its finished dot pages.
 * Layout stays here. Swift only draws the rectangles and text runs, for a printer raster or a PDF.
 */
export type NativeThermalDocument = {
  dpi: number;
  mm: { w: number; h: number };
  dots: { w: number; h: number };
  pages: NativeDotPage[];
};

export function nativeDotPage(page: DotPage): NativeDotPage {
  return { ink: page.ink.flatMap(({ x, y, w, h }) => [x, y, w, h]), text: page.text };
}

export function nativeThermalDocument(doc: ThermalDocument): NativeThermalDocument {
  return { dpi: doc.dpi, mm: doc.mm, dots: doc.dots, pages: doc.pages.map(nativeDotPage) };
}
