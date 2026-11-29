import type { DotPage, ThermalDocument } from './document';

/**
 * A thermal document as the iPhone app draws it: the physical page and its finished dot pages.
 * Layout stays here. Swift only draws the rectangles and text runs, for a printer raster or a PDF.
 */
export type NativeThermalDocument = {
  dpi: number;
  mm: { w: number; h: number };
  dots: { w: number; h: number };
  pages: DotPage[];
};

export function nativeThermalDocument(doc: ThermalDocument): NativeThermalDocument {
  return { dpi: doc.dpi, mm: doc.mm, dots: doc.dots, pages: doc.pages };
}
