/**
 * Pure text layout — greedy line wrapping, alignment and leading math for
 * TextSpec, shared by the type tool's live preview, its commit, the runs
 * dialog's re-rasterization and the post-transform re-raster (all through
 * rasterizeTextToCanvas). No DOM imports: Node tests drive it with a fake
 * measurer, the same split as the shape rasterizer.
 */
import type { TextSpec } from '../../src/types.js';

/** Resolved per-line style: run values falling back to the spec level. */
export interface LineStyle {
  color: [number, number, number];
  font: string;
  size: number;
}

/** Resolved style of one SOURCE line (run values falling back to spec). */
export function styleForLine(spec: TextSpec, lineIdx: number): LineStyle {
  const specStyle: LineStyle = { color: spec.color, font: spec.font, size: spec.size };
  if (!spec.runs) return specStyle;
  const lines = spec.content.split('\n');
  let charIdx = 0;
  for (let i = 0; i < lineIdx; i++) charIdx += (lines[i]?.length ?? 0) + 1;
  let idx = 0;
  for (const run of spec.runs) {
    if (charIdx >= idx && charIdx < idx + run.text.length) {
      return {
        color: run.color ?? spec.color,
        font: run.font ?? spec.font,
        size: run.size ?? spec.size,
      };
    }
    idx += run.text.length;
  }
  return specStyle;
}

export interface DisplayLine {
  text: string;
  style: LineStyle;
  /** x offset inside the wrap box, after alignment (0 for left) */
  x: number;
  /** absolute draw y (canvas space) */
  y: number;
  /** measured line width (the callback's value — spacing included there) */
  width: number;
}

/** Wraps `spec` into display lines at the box width and lays them out with
 *  alignment and leading. `measure` returns the drawn width of `text` in
 *  `style` (the rasterizer passes measureText with letterSpacing applied).
 *  box.x/y is the text origin (originX/Y or the tool's click point). */
export function layoutText(
  spec: TextSpec,
  box: { x: number; y: number; w: number },
  measure: (text: string, style: LineStyle) => number,
): DisplayLine[] {
  const wrapW = Math.max(8, spec.boxW ?? box.w);
  const leading = spec.lineHeight ?? 1.25;
  const out: DisplayLine[] = [];
  const source = spec.content.split('\n');
  let y = box.y;
  for (let i = 0; i < source.length; i++) {
    const st = styleForLine(spec, i);
    // greedy char wrap — CJK-safe (no space tokens) and matches the
    // historical behavior; a long unbreakable run overflows rather than
    // clipping mid-glyph
    const emit = (text: string): void => {
      const w = text ? measure(text, st) : 0;
      let x = 0;
      if (spec.align === 'center') x = Math.max(0, (wrapW - w) / 2);
      else if (spec.align === 'right') x = Math.max(0, wrapW - w);
      out.push({ text, style: st, x, y, width: w });
      y += st.size * leading;
    };
    const line = source[i];
    if (!line) {
      emit('');
      continue;
    }
    let acc = '';
    for (const ch of line) {
      if (acc && measure(acc + ch, st) > wrapW) {
        emit(acc);
        acc = ch;
      } else {
        acc += ch;
      }
    }
    emit(acc);
  }
  return out;
}
