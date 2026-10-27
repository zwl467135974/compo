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

/** canvas font shorthand with the spec's faux weight/style. */
export function fontShorthand(font: string, size: number, bold?: boolean, italic?: boolean): string {
  return `${italic ? 'italic ' : ''}${bold ? '700 ' : ''}${size}px ${font}`;
}

/** Wraps `spec` into display lines at the box width and lays them out with
 *  alignment and leading. `measure` returns the drawn width of `text` in
 *  `style` (the rasterizer passes measureText with letterSpacing applied).
 *  box.x/y is the text origin (originX/Y or the tool's click point);
 *  box.h bounds vertical columns (rasterizer passes the canvas remainder). */
export function layoutText(
  spec: TextSpec,
  box: { x: number; y: number; w: number; h: number },
  measure: (text: string, style: LineStyle) => number,
): DisplayLine[] {
  const wrapW = Math.max(8, spec.boxW ?? box.w);
  const leading = spec.lineHeight ?? 1.25;
  const out: DisplayLine[] = [];

  // 直排: each source line is a COLUMN of upright glyphs flowing
  // top-to-bottom; columns march right-to-left from the origin (the CJK
  // convention). Leading is the column pitch, boxH (or the canvas
  // remainder) bounds the column height.
  if (spec.direction === 'vertical') {
    const colPitch = spec.size * leading;
    const colH = Math.max(spec.size, spec.boxH ?? box.h);
    const step = spec.size + (spec.letterSpacing ?? 0);
    const perCol = Math.max(1, Math.floor(colH / step));
    const source = spec.content.split('\n');
    // the column index marches across source lines — a newline is a break
    // in the flow, not a return to the first column (PS 直排)
    let col = 0;
    for (let i = 0; i < source.length; i++) {
      const st = styleForLine(spec, i);
      if (!source[i]) {
        out.push({ text: '', style: st, x: -(col + 0.5) * colPitch, y: box.y, width: colPitch });
        col++;
        continue;
      }
      for (let c = 0; c * perCol < source[i].length; c++) {
        out.push({
          text: source[i].slice(c * perCol, (c + 1) * perCol),
          style: st,
          x: -(col + 0.5) * colPitch, // column center, relative to ox (leftward)
          y: box.y,
          width: colPitch,
        });
        col++;
      }
    }
    return out;
  }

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

export interface PathChar {
  ch: string;
  /** glyph center in canvas space */
  x: number;
  y: number;
  /** tangent angle (radians) — baseline direction along the path */
  angle: number;
}

/** Text-on-path: walks the polyline by arc length and centers each glyph
 *  on it, rotated to the local tangent (PS 路径文字). Glyphs past the end of
 *  the path are dropped (PS hides overflow). */
export function layoutOnPath(
  text: string,
  path: Array<{ x: number; y: number }>,
  measure: (ch: string) => number,
  letterSpacing = 0,
): PathChar[] {
  if (path.length < 2 || !text) return [];
  // cumulative arc lengths
  const cum: number[] = [0];
  for (let i = 1; i < path.length; i++) {
    cum.push(cum[i - 1] + Math.hypot(path[i].x - path[i - 1].x, path[i].y - path[i - 1].y));
  }
  const total = cum[cum.length - 1];
  const at = (s: number): { x: number; y: number; angle: number } => {
    let i = 1;
    while (i < cum.length - 1 && cum[i] < s) i++;
    const t = (s - cum[i - 1]) / ((cum[i] - cum[i - 1]) || 1);
    return {
      x: path[i - 1].x + (path[i].x - path[i - 1].x) * t,
      y: path[i - 1].y + (path[i].y - path[i - 1].y) * t,
      angle: Math.atan2(path[i].y - path[i - 1].y, path[i].x - path[i - 1].x),
    };
  };
  const out: PathChar[] = [];
  let s = 0;
  for (const ch of text) {
    if (ch === '\n') continue; // path text has no line breaks
    const w = measure(ch) + letterSpacing;
    s += w / 2;
    if (s > total) break;
    const p = at(s);
    out.push({ ch, x: p.x, y: p.y, angle: p.angle });
    s += w / 2;
  }
  return out;
}
