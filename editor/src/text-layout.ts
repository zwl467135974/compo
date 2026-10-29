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

/** One styled segment of a display line (per-run styling). */
export interface LineSpan {
  text: string;
  style: LineStyle;
  /** exact drawn width (the measure callback's value in this style) */
  width: number;
}

const specStyleOf = (spec: TextSpec): LineStyle => ({ color: spec.color, font: spec.font, size: spec.size });

const styleEq = (a: LineStyle, b: LineStyle): boolean =>
  a.color[0] === b.color[0] && a.color[1] === b.color[1] && a.color[2] === b.color[2] && a.font === b.font && a.size === b.size;

/** Line-local styled segments of source line `lineIdx`: runs are sliced at
 *  the newlines, chars without run coverage fall back to the spec style,
 *  adjacent same-style segments merge. */
export function lineSpans(spec: TextSpec, lineIdx: number): Array<{ text: string; style: LineStyle }> {
  const lines = spec.content.split('\n');
  const line = lines[lineIdx] ?? '';
  if (!line) return [];
  if (!spec.runs?.length) return [{ text: line, style: specStyleOf(spec) }];
  let start = 0;
  for (let i = 0; i < lineIdx; i++) start += (lines[i]?.length ?? 0) + 1;
  const out: Array<{ text: string; style: LineStyle }> = [];
  let idx = 0;
  for (const run of spec.runs) {
    const r0 = idx;
    idx += run.text.length;
    const s = Math.max(r0, start);
    const e = Math.min(idx, start + line.length);
    if (r0 >= start + line.length) break;
    if (e <= s) continue;
    const style: LineStyle = {
      color: run.color ?? spec.color,
      font: run.font ?? spec.font,
      size: run.size ?? spec.size,
    };
    const text = spec.content.slice(s, e);
    const prev = out[out.length - 1];
    if (prev && styleEq(prev.style, style)) prev.text += text;
    else out.push({ text, style });
  }
  if (!out.length) out.push({ text: line, style: specStyleOf(spec) });
  return out;
}

/** Resolved style of one SOURCE line (run values falling back to spec). */
export function styleForLine(spec: TextSpec, lineIdx: number): LineStyle {
  return lineSpans(spec, lineIdx)[0]?.style ?? specStyleOf(spec);
}

export interface DisplayLine {
  /** styled segments on this display line (per-run styling; empty line = []) */
  spans: LineSpan[];
  text: string;
  /** the line's FIRST span style (columns/直排 draw uniformly with it) */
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
        out.push({ spans: [], text: '', style: st, x: -(col + 0.5) * colPitch, y: box.y, width: colPitch });
        col++;
        continue;
      }
      for (let c = 0; c * perCol < source[i].length; c++) {
        out.push({
          // 直排 draws whole columns uniformly (the column's line style) —
          // spans stay empty; the rasterizer's vertical branch reads style
          spans: [],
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
    if (!source[i]) {
      out.push({ spans: [], text: '', style: styleForLine(spec, i), x: 0, y, width: 0 });
      y += spec.size * leading;
      continue;
    }
    // greedy char wrap across the styled spans — CJK-safe (no space tokens)
    // and matches the historical behavior; a long unbreakable run overflows
    // rather than clipping mid-glyph. Each display line carries its segments
    // with exact whole-segment widths (drawn and aligned per segment).
    const spans = lineSpans(spec, i);
    const open: Array<{ text: string; style: LineStyle }> = [];
    let openW = 0;
    const charW = new Map<string, number>();
    const widthOf = (ch: string, st: LineStyle): number => {
      const key = `${ch}|${st.font}|${st.size}`;
      let w = charW.get(key);
      if (w === undefined) {
        w = measure(ch, st);
        charW.set(key, w);
      }
      return w;
    };
    const emit = (): void => {
      const segs: LineSpan[] = open.map((s) => ({ text: s.text, style: s.style, width: s.text ? measure(s.text, s.style) : 0 }));
      const w = segs.reduce((a, b) => a + b.width, 0);
      let x = 0;
      if (spec.align === 'center') x = Math.max(0, (wrapW - w) / 2);
      else if (spec.align === 'right') x = Math.max(0, wrapW - w);
      const maxSize = segs.reduce((m, s) => Math.max(m, s.style.size), spec.size);
      out.push({ spans: segs, text: segs.map((s) => s.text).join(''), style: segs[0].style, x, y, width: w });
      y += maxSize * leading;
      open.length = 0;
      openW = 0;
    };
    for (const sp of spans) {
      let seg = '';
      let segW = 0;
      for (const ch of sp.text) {
        const cw = widthOf(ch, sp.style);
        if ((open.length > 0 || seg) && openW + segW + cw > wrapW) {
          if (seg) open.push({ text: seg, style: sp.style });
          emit();
          seg = ch;
          segW = cw;
        } else {
          seg += ch;
          segW += cw;
        }
      }
      if (seg) {
        open.push({ text: seg, style: sp.style });
        openW += segW;
      }
    }
    emit();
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
