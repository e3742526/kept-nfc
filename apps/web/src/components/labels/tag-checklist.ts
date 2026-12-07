import type { PrintRect } from '@kept/shared';

export type TagAssociations = { nfc?: string | undefined; uhf?: boolean | undefined };
type TagChecks = { nfc: boolean; uhf: boolean };

export function tagChecks(label: TagAssociations, markNfc = true): TagChecks {
  return { nfc: markNfc && label.nfc === 'verified', uhf: label.uhf === true };
}

export function checklistLayout(size: number, stacked = false) {
  const gap = Math.ceil(size * 0.28);
  const captionX = size + gap;
  // Both captions are three characters in the printed monospaced font.
  const itemWidth = captionX + Math.ceil(size * 1.8);
  const advance = itemWidth + gap;
  return {
    size,
    captionX,
    width: stacked ? itemWidth : advance + itemWidth,
    height: stacked ? 2 * size + gap : size,
    secondX: stacked ? 0 : advance,
    secondY: stacked ? size + gap : 0,
  };
}

export type ChecklistLayout = ReturnType<typeof checklistLayout>;

/** Keep both tags in one row when there is room, or stack them on a narrow label. */
export function fitChecklist(w: number, h: number, min: number, preferred: number) {
  for (const stacked of [false, true]) {
    for (let size = Math.min(preferred, h); size >= min; size--) {
      const layout = checklistLayout(size, stacked);
      if (layout.width <= w && layout.height <= h) return layout;
    }
  }
  return null;
}

/** A single dot grid for print HTML, PNGs and thermal documents. */
export function checklistInk(layout: ChecklistLayout, checks: TagChecks, x: number, y: number) {
  const { size, captionX, secondX, secondY } = layout;
  const stroke = Math.max(1, Math.floor(size / 12));
  const ink: PrintRect[] = [];
  const text = [
    { value: 'NFC', x: x + captionX, y: y + Math.round(size * 0.85), size },
    {
      value: 'UHF',
      x: x + secondX + captionX,
      y: y + secondY + Math.round(size * 0.85),
      size,
    },
  ];
  for (const [left, top, checked] of [
    [x, y, checks.nfc],
    [x + secondX, y + secondY, checks.uhf],
  ] as const) {
    ink.push(
      { x: left, y: top, w: size, h: stroke },
      { x: left, y: top + size - stroke, w: size, h: stroke },
      { x: left, y: top, w: stroke, h: size },
      { x: left + size - stroke, y: top, w: stroke, h: size },
    );
    if (checked) {
      const elbow = Math.round(size * 0.18);
      for (let step = 0; step < Math.round(size * 0.55); step++) {
        ink.push({
          x: left + Math.round(size * 0.22) + step,
          y: top + Math.round(size * 0.5) + (step <= elbow ? step : 2 * elbow - step),
          w: stroke,
          h: stroke,
        });
      }
    }
  }
  return { ink, text };
}
