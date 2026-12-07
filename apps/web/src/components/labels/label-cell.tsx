/**
 * One printed label (D120, D134), the only way a label is drawn in HTML: the print sheet uses it
 * at its millimetre size, and the builder's sheet preview uses the same component, scaled down.
 * The QR of `<public-url>/l/<code>`, or of the code alone (qr.ts), with its quiet zone, the code large in Plex Mono, then the
 * name and where it lives. Always black on white, whatever the theme: it is paper. The code is
 * the chip's printed form (7KQ‑4MZ, a non-breaking hyphen) and stays left to right in every
 * language (D143); the name and place take their own direction (`dir=auto`) and the browser
 * shapes Arabic (D97). A compact stock prints the QR and code only; tape prints the code large and
 * the name, with a QR only where the tape is wide enough, the code in a column of its own where it
 * isn't (#303). A write-in label (the OL330 sheet) prints the code and the QR across the top and
 * grey lines to write on under them; with no name yet, "Contents" over a short line by the code.
 *
 * The name and place are never cut: fit.ts wraps them into lines and steps the font down to the
 * readable minimum, and each line is set as its own block, so the preview, the print and the
 * phone PNGs break them in exactly the same places.
 *
 * Sizes are millimetres from `cellMetrics`, set through React's style prop (the CSSOM, which the
 * CSP allows; a `style` attribute in markup it would not).
 */
import type { LabelStock } from '@kept/shared';
import { useLingui } from '@lingui/react/macro';
import { type ReactNode, useMemo } from 'react';
import type { LabelCellContent } from '@/api/capture/types';
import { FIT_LINE_HEIGHT, type FittedText, fitLabel, type LabelFit, type TextMeasure } from './fit';
import {
  type CellMetrics,
  CODE_TRACKING,
  captionText,
  cellMetrics,
  checklistMm,
  LABEL_MONO,
  LABEL_SANS,
  mm,
  PAPER_CHECKLIST,
  PLACE_INK,
  paperChecklist,
  RULE_INK,
  RULE_WIDTH,
  shownCode,
} from './layout';
import { type Encode, qrMatrix, qrPath, qrValue, useQrContent } from './qr';
import { checklistInk, type TagAssociations, tagChecks } from './tag-checklist';

export function LabelCell({
  label,
  stock,
  encode,
  measure,
}: {
  label: LabelCellContent;
  stock: LabelStock;
  /** The QR encoder; null while it loads (the square stays white until then). */
  encode: Encode | null;
  /** How the name and place are measured (`useLabelMeasure`). */
  measure: TextMeasure;
}) {
  const m = cellMetrics(stock);
  const footer = paperChecklist(stock, m);
  const tags = footer ? <TagChecklist x={footer.x} y={footer.y} label={label} /> : null;
  const reserve = footer?.reserve ?? 0;
  const room = m.room - (m.codeColumn > 0 ? 0 : reserve);
  const value = qrValue(label, useQrContent());
  const qr = useMemo(() => {
    if (!encode || m.qr === 0) return null;
    const matrix = qrMatrix(encode, value);
    return { d: qrPath(matrix), n: matrix.length };
  }, [encode, value, m.qr]);
  const fit = useMemo(() => fitLabel(stock, label, measure), [stock, label, measure]);
  const code = (
    <bdi
      dir="ltr"
      data-slot="label-code"
      className="block font-semibold whitespace-nowrap"
      style={{
        fontFamily: LABEL_MONO,
        fontSize: mm(m.code),
        lineHeight: 1,
        letterSpacing: `${CODE_TRACKING}em`,
      }}
    >
      {shownCode(label)}
    </bdi>
  );
  const qrSvg =
    m.qr > 0 ? (
      <svg
        aria-hidden="true"
        data-slot="label-qr"
        viewBox={qr ? `0 0 ${qr.n} ${qr.n}` : '0 0 1 1'}
        width={mm(m.qr)}
        height={mm(m.qr)}
        shapeRendering="crispEdges"
        className={m.ruled ? 'absolute' : 'shrink-0'}
        style={
          m.ruled
            ? { insetInlineEnd: mm(m.pad), insetBlockStart: mm(m.pad) }
            : footer?.qrTop
              ? { alignSelf: 'start' }
              : undefined
        }
      >
        <rect width="100%" height="100%" fill="#FFFFFF" />
        {qr ? <path d={qr.d} fill="#000000" /> : null}
      </svg>
    ) : null;
  if (m.ruled)
    return <RuledLabel m={m} ruled={m.ruled} fit={fit} code={code} qr={qrSvg} tags={tags} />;
  return (
    <div
      dir="ltr"
      data-slot="label"
      data-fits={fit.fits ? undefined : 'false'}
      data-arrange={m.stacked ? 'stacked' : undefined}
      className={
        m.stacked
          ? 'relative flex size-full flex-col items-center overflow-hidden bg-white text-center text-black'
          : 'relative flex size-full items-center overflow-hidden bg-white text-black'
      }
      style={
        m.stacked
          ? { padding: mm(m.pad), rowGap: mm(m.pad * 0.6) }
          : { padding: mm(m.pad), columnGap: mm(m.pad) }
      }
    >
      {qrSvg}
      {m.codeColumn > 0 ? (
        // Narrow tape: the code in a column of its own, as large as the tape allows.
        <div
          className="grid shrink-0 self-start content-center"
          style={{ inlineSize: mm(m.codeColumn), blockSize: mm(m.room - reserve) }}
        >
          {code}
        </div>
      ) : null}
      <div
        className={
          m.stacked ? 'grid min-h-0 min-w-0 justify-items-center' : 'grid min-w-0 self-start'
        }
        // `safe`: a label too long even at the smallest size overflows at the bottom, never
        // above the code. Stacked, the text column is the room under the QR.
        style={
          m.stacked
            ? {
                inlineSize: mm(m.text),
                blockSize: mm(room),
                rowGap: mm(m.pad * 0.6),
                alignContent: 'start',
              }
            : {
                inlineSize: mm(m.text),
                blockSize: mm(room),
                rowGap: mm(m.pad * 0.6),
                alignContent: 'safe center',
              }
        }
      >
        {m.codeColumn > 0 ? null : code}
        {fit.name ? <Lines slot="label-name" part={fit.name} weight={600} color="#000000" /> : null}
        {fit.path ? (
          <Lines slot="label-place" part={fit.path} weight={400} color={PLACE_INK} />
        ) : null}
      </div>
      {tags}
    </div>
  );
}

function TagChecklist({ x, y, label }: { x: number; y: number; label: TagAssociations }) {
  const { width, height } = PAPER_CHECKLIST;
  const { ink, text } = checklistInk(PAPER_CHECKLIST, tagChecks(label), 0, 0);
  return (
    <svg
      aria-hidden
      data-slot="label-tag-checklist"
      className="absolute"
      style={{ insetInlineStart: mm(x), insetBlockStart: mm(y) }}
      width={mm(checklistMm(width))}
      height={mm(checklistMm(height))}
      viewBox={`0 0 ${width} ${height}`}
    >
      {ink.map(({ x, y, w, h }) => (
        <rect key={`${x},${y},${w},${h}`} x={x} y={y} width={w} height={h} fill="#000000" />
      ))}
      {text.map(({ value, x, y, size }) => (
        <text key={value} x={x} y={y} fontFamily={LABEL_MONO} fontSize={size} fill="#000000">
          {value}
        </text>
      ))}
    </svg>
  );
}

/**
 * A write-in label: everything placed in millimetres from the label's top-left corner, as the
 * PNG draws it. The code heads the column beside the QR; under it the name and place, or, on a
 * label with no name yet, "Contents" and a short line to write it on.
 */
function RuledLabel({
  m,
  ruled,
  fit,
  code,
  qr,
  tags,
}: {
  m: CellMetrics;
  ruled: NonNullable<CellMetrics['ruled']>;
  fit: LabelFit;
  code: ReactNode;
  qr: ReactNode;
  tags: ReactNode;
}) {
  const { t } = useLingui();
  const blank = !fit.name && !fit.path;
  const line = (key: string, top: number, width: number | null) => (
    <div
      key={key}
      data-slot="label-rule"
      className="absolute"
      style={{
        insetInlineStart: mm(m.pad),
        ...(width === null ? { insetInlineEnd: mm(m.pad) } : { inlineSize: mm(width) }),
        insetBlockStart: mm(top),
        borderBlockStart: `${mm(RULE_WIDTH)} solid ${RULE_INK}`,
      }}
    />
  );
  return (
    <div
      dir="ltr"
      data-slot="label"
      data-fits={fit.fits ? undefined : 'false'}
      data-arrange="ruled"
      className="relative size-full overflow-hidden bg-white text-black"
    >
      <div
        className="absolute grid min-w-0"
        style={{
          insetInlineStart: mm(m.pad),
          insetBlockStart: mm(m.pad),
          inlineSize: mm(m.text),
          blockSize: mm(m.room),
          rowGap: mm(m.pad * 0.6),
          alignContent: 'start',
        }}
      >
        {code}
        {fit.name ? <Lines slot="label-name" part={fit.name} weight={600} color="#000000" /> : null}
        {fit.path ? (
          <Lines slot="label-place" part={fit.path} weight={400} color={PLACE_INK} />
        ) : null}
        {blank ? (
          <p
            data-slot="label-caption"
            className="m-0 whitespace-nowrap"
            style={{
              fontFamily: LABEL_SANS,
              fontSize: mm(ruled.caption),
              fontWeight: 400,
              lineHeight: 1,
            }}
          >
            {captionText(t`Contents`)}
          </p>
        ) : null}
      </div>
      {blank ? line('blank', ruled.blank, m.text) : null}
      {qr}
      {tags}
      {ruled.rules.map((y) => line(`rule-${y}`, y, null))}
    </div>
  );
}

/** A name or place as its fitted lines, one block each, so the browser never breaks them again. */
function Lines({
  slot,
  part,
  weight,
  color,
}: {
  slot: string;
  part: FittedText;
  weight: 400 | 600;
  color: string;
}) {
  return (
    <p
      dir="auto"
      data-slot={slot}
      className="m-0"
      style={{
        fontFamily: LABEL_SANS,
        fontSize: mm(part.size),
        fontWeight: weight,
        lineHeight: FIT_LINE_HEIGHT,
        color,
      }}
    >
      {part.lines.map((line, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: a line is its position
        <span key={i} className="block whitespace-nowrap">
          {line}
        </span>
      ))}
    </p>
  );
}
