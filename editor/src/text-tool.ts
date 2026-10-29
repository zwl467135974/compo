/**
 * Type tool (T): click places point text; a DRAG first defines a paragraph
 * box (PS 段落文字) whose width the text wraps at. An inline textarea
 * overlays the canvas with live fillText preview; Ctrl+Enter commits a NEW
 * image layer whose pixels are the rasterized text (plus `text` metadata for
 * re-editing), Esc cancels. Re-edit: double-click a text layer's row (or
 * click on its glyphs with the type tool). Rasterization happens once at
 * commit — the engine just renders a PNG; every commit writes a NEW file so
 * undo walks each edit back cleanly.
 */
import { layoutText, layoutOnPath, fontShorthand } from './text-layout.js';
import { makeStyleWarp, applyWarp, type StyleWarp } from './text-warp.js';
import type { TextRun, TextSpec, TextWarpStyle } from '../../src/types.js';
import type { DocumentModel } from './document.js';
import type { Viewport } from './viewport.js';

export type { LineStyle } from './text-layout.js';

/** ---- per-run styling (inline, while typing) --------------------------
 *  The session keeps a TextRun[] aligned to the live content: typing splices
 *  runs (inserted chars inherit the style at the edit's left edge, PS habit),
 *  and options-bar colour/font/size changes with a NON-COLLAPSED selection
 *  restyle exactly that range. A collapsed caret keeps PS's whole-layer
 *  semantics — every run's override is reset so a styled segment is never
 *  stuck on its old colour. */

const runEq = (a: TextRun, b: TextRun): boolean =>
  (a.color?.[0] === b.color?.[0] && a.color?.[1] === b.color?.[1] && a.color?.[2] === b.color?.[2])
  && a.font === b.font && a.size === b.size;

function pick(r: TextRun): TextRun {
  return {
    text: '',
    ...(r.color !== undefined ? { color: [...r.color] as [number, number, number] } : {}),
    ...(r.font !== undefined ? { font: r.font } : {}),
    ...(r.size !== undefined ? { size: r.size } : {}),
  };
}

function mergeRuns(runs: TextRun[]): void {
  for (let i = runs.length - 1; i >= 0; i--) {
    if (!runs[i].text) {
      runs.splice(i, 1);
    } else if (i > 0 && runEq(runs[i - 1], runs[i])) {
      runs[i - 1].text += runs[i].text;
      runs.splice(i, 1);
    }
  }
}

/** Splits runs in place so a run boundary exists exactly at `pos`. */
function splitRunAt(runs: TextRun[], pos: number): void {
  let idx = 0;
  for (let i = 0; i < runs.length; i++) {
    const len = runs[i].text.length;
    if (pos > idx && pos < idx + len) {
      const a = runs[i];
      const b = pick(a);
      b.text = a.text.slice(pos - idx);
      a.text = a.text.slice(0, pos - idx);
      runs.splice(i + 1, 0, b);
    }
    idx += len;
  }
}

/** Restyles [from, to) with the patch's set fields; adjacent equal runs merge. */
export function styleRunRange(runs: TextRun[], from: number, to: number, patch: Partial<TextRun>): void {
  splitRunAt(runs, from);
  splitRunAt(runs, to);
  let idx = 0;
  for (const r of runs) {
    const e = idx + r.text.length;
    if (r.text && idx >= from && e <= to) {
      if (patch.color !== undefined) r.color = [...patch.color] as [number, number, number];
      if (patch.font !== undefined) r.font = patch.font;
      if (patch.size !== undefined) r.size = patch.size;
    }
    idx = e;
  }
  mergeRuns(runs);
}

/** Aligns runs to a content edit [from,to)→insert (cut the covered coverage,
 *  insert in the style of the char before the edit). */
export function spliceRuns(runs: TextRun[], from: number, to: number, insert: string): void {
  splitRunAt(runs, from);
  splitRunAt(runs, to);
  const covering = (pos: number): TextRun | undefined => {
    let idx = 0;
    for (const r of runs) {
      if (pos >= idx && pos < idx + r.text.length) return r;
      idx += r.text.length;
    }
    return undefined;
  };
  const inherit = pick(covering(from - 1) ?? covering(from) ?? { text: '' });
  const out: TextRun[] = [];
  let idx = 0;
  let placed = false;
  for (const r of runs) {
    if (!placed && idx >= from) {
      if (insert) out.push({ ...inherit, text: insert });
      placed = true;
    }
    const e = idx + r.text.length;
    if (e <= from || idx >= to) {
      out.push(r);
    } else {
      const pre = r.text.slice(0, Math.max(0, from - idx));
      const post = r.text.slice(Math.min(r.text.length, to - idx));
      if (pre) out.push({ ...pick(r), text: pre });
      if (post) out.push({ ...pick(r), text: post });
    }
    idx = e;
  }
  if (!placed && insert) out.push({ ...inherit, text: insert });
  runs.length = 0;
  runs.push(...out);
  mergeRuns(runs);
}

/** Shared text rasterizer — the type tool's live preview, its commit, the
 *  runs dialog's re-rasterization and the post-transform re-raster all draw
 *  through here (layout: wrap/align/leading/vertical/on-path live in
 *  text-layout.ts). */
export function rasterizeTextToCanvas(
  spec: TextSpec,
  W: number,
  H: number,
  origin?: { x: number; y: number },
): HTMLCanvasElement {
  const ox = origin?.x ?? spec.originX ?? 32;
  const oy = origin?.y ?? spec.originY ?? 32;
  const cv = document.createElement('canvas');
  cv.width = W;
  cv.height = H;
  const ctx = cv.getContext('2d')!;
  ctx.textBaseline = 'top';
  // letterSpacing (Chromium 99+) — measureText accounts for it, so wrap and
  // alignment stay correct; engines without it degrade to zero spacing
  const spacing = spec.letterSpacing ?? 0;
  if (spacing !== 0 && 'letterSpacing' in ctx) {
    (ctx as CanvasRenderingContext2D & { letterSpacing: string }).letterSpacing = `${spacing}px`;
  }
  const fontOf = (st: { font: string; size: number }): string => fontShorthand(st.font, st.size, spec.bold, spec.italic);
  const fillOf = (st: { color: [number, number, number] }): string => `rgb(${st.color.join(',')})`;

  // 路径文字: glyphs centered on the polyline, rotated to the tangent
  if (spec.path && spec.path.length >= 2) {
    const st = { color: spec.color, font: spec.font, size: spec.size };
    ctx.font = fontOf(st);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const chars = layoutOnPath(spec.content, spec.path, (ch) => ctx.measureText(ch).width, spacing);
    for (const c of chars) {
      ctx.save();
      ctx.translate(c.x, c.y);
      ctx.rotate(c.angle);
      ctx.fillStyle = fillOf(st);
      ctx.fillText(c.ch, 0, 0);
      ctx.restore();
    }
    return cv;
  }

  const lines = layoutText(spec, { x: ox, y: oy, w: W - ox, h: H - oy }, (text, st) => {
    ctx.font = fontOf(st);
    return ctx.measureText(text).width;
  });

  // 直排: upright glyphs stacked in columns (DisplayLine.x is the column
  // CENTER relative to ox — columns march leftward)
  if (spec.direction === 'vertical') {
    ctx.textAlign = 'center';
    const step = spec.size + spacing;
    for (const ln of lines) {
      if (!ln.text) continue;
      ctx.fillStyle = fillOf(ln.style);
      ctx.font = fontOf(ln.style);
      const cx = ox + ln.x;
      for (let k = 0; k < ln.text.length; k++) {
        ctx.fillText(ln.text[k], cx, ln.y + k * step);
      }
    }
    return cv;
  }

  // Warp Text (v9): the laid-out block bent through one of the fifteen
  // preset envelopes — each glyph lands at its warped anchor, rotated to the
  // local tangent (chars are the subdivision unit; kerning within a span is
  // not preserved under warp, matching how PS flattens warped type)
  const warp: StyleWarp | null = spec.warp
    ? makeStyleWarp(
      spec.warp.style, spec.warp.bend ?? 0, spec.warp.hDistort ?? 0, spec.warp.vDistort ?? 0,
      false,
      [
        ox + Math.min(...lines.map((l) => l.x)),
        lines[0].y,
        ox + Math.max(...lines.map((l) => l.x + l.width)),
        lines[lines.length - 1].y + spec.size,
      ],
    )
    : null;

  const tangentAt = (x: number, y: number): number => {
    const a = applyWarp(warp!, x, y);
    const b = applyWarp(warp!, x + 2, y);
    return Math.atan2(b[1] - a[1], b[0] - a[0]);
  };
  const warpedLine = (x0: number, x1: number, y: number): void => {
    // a straight decoration (underline/strike) follows the warp as a sampled
    // polyline, ~6 px steps
    ctx.beginPath();
    const step = Math.max(4, (x1 - x0) / 64);
    for (let x = x0; x <= x1 + 0.01; x += step) {
      const p = applyWarp(warp!, Math.min(x, x1), y);
      x === x0 ? ctx.moveTo(p[0], p[1]) : ctx.lineTo(p[0], p[1]);
    }
    ctx.stroke();
  };

  for (const ln of lines) {
    if (!ln.text) continue;
    // per-run styling: walk the line's segments, each in its own font/colour
    let dx = ox + ln.x;
    const spans = ln.spans.length
      ? ln.spans
      : [{ text: ln.text, style: ln.style, width: ln.width }];
    for (const sp of spans) {
      ctx.font = fontOf(sp.style);
      ctx.fillStyle = fillOf(sp.style);
      if (warp) {
        let cx = dx;
        for (const ch of sp.text) {
          const p = applyWarp(warp, cx, ln.y);
          ctx.save();
          ctx.translate(p[0], p[1]);
          ctx.rotate(tangentAt(cx, ln.y));
          ctx.fillText(ch, 0, 0);
          ctx.restore();
          cx += ctx.measureText(ch).width;
        }
      } else {
        ctx.fillText(sp.text, dx, ln.y);
      }
      dx += sp.width;
    }
    if (spec.underline || spec.strike) {
      // faux decorations in the line's first span colour; thickness ~1/14 em
      ctx.strokeStyle = fillOf(spans[0].style);
      ctx.lineWidth = Math.max(1, spec.size / 14);
      const th = ctx.lineWidth;
      const decoY = spec.strike ? ln.y + spec.size * 0.45 : ln.y + spec.size * 0.98;
      if (spec.underline && spec.strike) {
        const y2 = ln.y + spec.size * 0.98;
        if (warp) { warpedLine(ox + ln.x, ox + ln.x + ln.width, decoY); warpedLine(ox + ln.x, ox + ln.x + ln.width, y2); }
        else {
          ctx.beginPath();
          ctx.moveTo(ox + ln.x, decoY); ctx.lineTo(ox + ln.x + ln.width, decoY);
          ctx.moveTo(ox + ln.x, y2); ctx.lineTo(ox + ln.x + ln.width, y2);
          ctx.stroke();
        }
      } else if (warp) {
        warpedLine(ox + ln.x, ox + ln.x + ln.width, decoY);
      } else {
        ctx.beginPath();
        ctx.moveTo(ox + ln.x, decoY);
        ctx.lineTo(ox + ln.x + ln.width, decoY);
        ctx.stroke();
      }
      void th;
    }
  }
  return cv;
}

export class TextTool {
  active = false;
  private overlay: HTMLDivElement | null = null;
  private textarea: HTMLTextAreaElement | null = null;
  private preview: HTMLCanvasElement | null = null;
  private origin = { x: 0, y: 0 };
  /** paragraph-box width for the CURRENT session (drag-created or inherited
   *  from the edited spec); null = point text wrapping at the canvas edge */
  private boxW: number | null = null;
  private editingLayerId: string | null = null;
  /** dev/test inspection: which layer is being edited */
  get editingTarget(): string | null {
    return this.editingLayerId;
  }
  /** options-bar overrides for the CURRENT session (font/size/align/leading/
   *  spacing/direction/faux-style/color from the text options bar; a fresh
   *  open picks them up, edits apply live) */
  sessionStyle: {
    font: string | null;
    size: number | null;
    color: [number, number, number] | null;
    align: TextSpec['align'] | null;
    lineHeight: number | null;
    letterSpacing: number | null;
    direction: TextSpec['direction'] | null;
    bold: boolean | null;
    italic: boolean | null;
    underline: boolean | null;
    strike: boolean | null;
  } = { font: null, size: null, color: null, align: null, lineHeight: null, letterSpacing: null, direction: null, bold: null, italic: null, underline: null, strike: null };
  /** Warp Text session settings (v9); seeded from the edited spec */
  sessionWarp: { style: TextWarpStyle; bend: number; hDistort: number; vDistort: number } | null = null;
  /** path-text session: doc-space polyline captured at open (click on a pen
   *  path with the type tool); null = ordinary (box/point) text */
  private sessionPath: Array<{ x: number; y: number }> | null = null;
  /** live per-run styling: aligned to the textarea content at every edit;
   *  null until the session needs it (a selection style, or re-editing a
   *  layer that already has runs) */
  private sessionRuns: TextRun[] | null = null;
  /** the content the runs are currently aligned to (diff base) */
  private prevContent = '';

  /** Options-bar backfill (audit ✗9): selecting a text layer with the type
   *  tool shows THAT layer's properties in the bar — no session needed. The
   *  values also become the seed for the next session (PS: the bar carries
   *  over). */
  adoptSpec(spec: TextSpec): void {
    this.sessionStyle.font = spec.font ?? this.sessionStyle.font;
    this.sessionStyle.size = spec.size ?? this.sessionStyle.size;
    this.sessionStyle.color = spec.color ?? this.sessionStyle.color;
    this.sessionStyle.align = spec.align ?? this.sessionStyle.align;
    this.sessionStyle.lineHeight = spec.lineHeight ?? this.sessionStyle.lineHeight;
    this.sessionStyle.letterSpacing = spec.letterSpacing ?? this.sessionStyle.letterSpacing;
    this.sessionStyle.direction = spec.direction ?? this.sessionStyle.direction;
    this.sessionStyle.bold = spec.bold ?? this.sessionStyle.bold;
    this.sessionStyle.italic = spec.italic ?? this.sessionStyle.italic;
  }

  /** Options-bar hook: applies styling to the live session (if one is open)
   *  and remembers it for the next text. With an open session and a
   *  NON-COLLAPSED textarea selection, colour/font/size restyle exactly the
   *  selected characters (PS selection semantics) — the rest of the text is
   *  pinned to its current look by materializing it as explicit runs; a
   *  collapsed caret keeps the whole-text behaviour and resets run overrides
   *  so styled segments follow. */
  applyOptions(opts: {
    font?: string;
    size?: number;
    color?: [number, number, number];
    align?: TextSpec['align'];
    lineHeight?: number;
    letterSpacing?: number;
    direction?: TextSpec['direction'];
    bold?: boolean;
    italic?: boolean;
    underline?: boolean;
    strike?: boolean;
  }): void {
    // the session's CURRENT effective look — needed before sessionStyle moves
    const before = {
      color: this.sessionStyle.color ?? this.fg(),
      font: this.sessionStyle.font ?? this.editingDefaults().font,
      size: this.sessionStyle.size ?? this.editingDefaults().size,
    };
    if (opts.font !== undefined) this.sessionStyle.font = opts.font;
    if (opts.size !== undefined) this.sessionStyle.size = Math.max(4, Math.min(500, opts.size));
    if (opts.color !== undefined) this.sessionStyle.color = opts.color;
    if (opts.align !== undefined) this.sessionStyle.align = opts.align;
    if (opts.lineHeight !== undefined) this.sessionStyle.lineHeight = Math.max(0.2, Math.min(5, opts.lineHeight));
    if (opts.letterSpacing !== undefined) this.sessionStyle.letterSpacing = Math.max(-50, Math.min(200, opts.letterSpacing));
    if (opts.direction !== undefined) this.sessionStyle.direction = opts.direction;
    if (opts.bold !== undefined) this.sessionStyle.bold = opts.bold;
    if (opts.italic !== undefined) this.sessionStyle.italic = opts.italic;
    if (opts.underline !== undefined) this.sessionStyle.underline = opts.underline;
    if (opts.strike !== undefined) this.sessionStyle.strike = opts.strike;
    if (this.active && this.textarea) {
      const patch: Partial<TextRun> = {};
      if (opts.color !== undefined) patch.color = opts.color;
      if (opts.font !== undefined) patch.font = opts.font;
      if (opts.size !== undefined) patch.size = Math.max(4, Math.min(500, opts.size));
      if (Object.keys(patch).length) {
        if (this.textarea.selectionStart !== this.textarea.selectionEnd) {
          if (!this.sessionRuns) {
            // pin the whole text to its current look; only the selection moves
            this.sessionRuns = [{ text: this.prevContent, color: [...before.color], font: before.font, size: before.size }];
          }
          styleRunRange(this.sessionRuns, this.textarea.selectionStart, this.textarea.selectionEnd, patch);
        } else if (this.sessionRuns) {
          styleRunRange(this.sessionRuns, 0, this.prevContent.length, patch);
        }
      }
    }
    if (this.active) this.rasterize();
  }

  /** Warp dialog hook: sets/clears the session's warp and re-previews. */
  applyWarp(w: { style: TextWarpStyle; bend: number; hDistort: number; vDistort: number } | null): void {
    this.sessionWarp = w;
    if (this.active) this.rasterize();
  }

  /** The editing layer's spec-level defaults (or the tool's own for fresh
   *  text) — the fallbacks spec() resolves through. */
  private editingDefaults(): { font: string; size: number } {
    const editing = this.editingLayerId ? this.doc.layers.find((l) => l.id === this.editingLayerId)?.text : undefined;
    return {
      font: editing?.font ?? '"Microsoft YaHei", system-ui, sans-serif',
      size: editing?.size ?? 48,
    };
  }

  constructor(
    private readonly doc: DocumentModel,
    private readonly viewport: Viewport,
    private readonly fg: () => [number, number, number],
    private readonly onDone: () => void,
  ) {}

  // ---- paragraph-box drag (PS: drag with the type tool = 段落文字) -------
  private dragFrom: { x: number; y: number } | null = null;
  private dragNow: { x: number; y: number } | null = null;

  get boxDragging(): boolean {
    return this.dragFrom !== null;
  }

  /** live dashed-rect state for the viewport overlay */
  get pendingBox(): { x: number; y: number; w: number; h: number } | null {
    if (!this.dragFrom || !this.dragNow) return null;
    return {
      x: Math.min(this.dragFrom.x, this.dragNow.x),
      y: Math.min(this.dragFrom.y, this.dragNow.y),
      w: Math.abs(this.dragFrom.x - this.dragNow.x),
      h: Math.abs(this.dragFrom.y - this.dragNow.y),
    };
  }

  beginBoxDrag(docX: number, docY: number): void {
    if (this.active) return;
    this.dragFrom = { x: docX, y: docY };
    this.dragNow = { x: docX, y: docY };
  }

  dragBoxTo(docX: number, docY: number): void {
    if (!this.dragFrom) return;
    this.dragNow = { x: docX, y: docY };
  }

  /** up: a wide-enough drag opens a boxed paragraph at the rect's top-left;
   *  a plain click stays point text at the press point */
  endBoxDrag(): void {
    const from = this.dragFrom;
    const now = this.dragNow;
    this.dragFrom = null;
    this.dragNow = null;
    if (!from || this.active) return;
    const w = Math.abs((now?.x ?? from.x) - from.x);
    const h = Math.abs((now?.y ?? from.y) - from.y);
    if (w >= 24 && h >= 12) {
      this.open(Math.min(from.x, now!.x), Math.min(from.y, now!.y), null, w);
    } else {
      this.open(from.x, from.y, null);
    }
  }

  pointerDown(docX: number, docY: number): void {
    if (this.active) return;
    this.open(docX, docY, null);
  }

  /** Opens the editor at doc coords; editingLayerId replaces that layer.
   *  `path` starts a path-text session (PS 路径文字 — glyphs flow along the
   *  polyline; align/box/leading are ignored). */
  open(docX: number, docY: number, editingLayerId: string | null, boxW?: number, path?: Array<{ x: number; y: number }>): void {
    this.close(false);
    this.active = true;
    this.editingLayerId = editingLayerId;
    // re-editing opens at the committed origin, not the layer's transform
    // origin (text layers are canvas-sized; the text itself sits at origin)
    if (editingLayerId) {
      const prev = this.doc.layers.find((l) => l.id === editingLayerId)?.text;
      if (prev?.originX !== undefined) {
        docX = prev.originX;
        docY = prev.originY ?? 32;
      }
    }
    this.origin = { x: docX, y: docY };
    // the options bar reflects the session: edited spec's values, or the
    // remembered bar values for fresh text
    const seed = editingLayerId ? this.doc.layers.find((l) => l.id === editingLayerId)?.text : undefined;
    this.sessionStyle.font = seed?.font ?? this.sessionStyle.font;
    this.sessionStyle.size = seed?.size ?? this.sessionStyle.size;
    this.sessionStyle.align = seed?.align ?? this.sessionStyle.align;
    this.sessionStyle.lineHeight = seed?.lineHeight ?? this.sessionStyle.lineHeight;
    this.sessionStyle.letterSpacing = seed?.letterSpacing ?? this.sessionStyle.letterSpacing;
    this.sessionStyle.direction = seed?.direction ?? this.sessionStyle.direction;
    this.sessionStyle.bold = seed?.bold ?? this.sessionStyle.bold;
    this.sessionStyle.italic = seed?.italic ?? this.sessionStyle.italic;
    this.sessionStyle.underline = seed?.underline ?? this.sessionStyle.underline;
    this.sessionStyle.strike = seed?.strike ?? this.sessionStyle.strike;
    this.sessionWarp = seed?.warp
      ? { style: seed.warp.style, bend: seed.warp.bend ?? 0, hDistort: seed.warp.hDistort ?? 0, vDistort: seed.warp.vDistort ?? 0 }
      : null;
    this.boxW = boxW ?? seed?.boxW ?? null;
    this.sessionPath = path ?? seed?.path ?? null;
    if (this.sessionPath) {
      this.origin = { x: this.sessionPath[0].x, y: this.sessionPath[0].y };
      docX = this.origin.x;
      docY = this.origin.y;
    }

    const host = this.viewport.canvas.parentElement!;
    const overlay = document.createElement('div');
    overlay.className = 'text-editor';
    const start = this.viewport.toScreen(docX, docY);
    overlay.style.left = `${start.x}px`;
    overlay.style.top = `${start.y}px`;

    const preview = document.createElement('canvas');
    preview.className = 'text-preview';
    overlay.append(preview);

    const ta = document.createElement('textarea');
    ta.className = 'text-input';
    ta.placeholder = '输入文字… Enter 换行 / Ctrl+Enter 提交 / Esc 取消';
    const spec = editingLayerId ? this.doc.layers.find((l) => l.id === editingLayerId)?.text : undefined;
    ta.value = spec?.content ?? '';
    // per-run styling session: re-editing a styled layer adopts its runs
    // (deep-copied — the layer's spec must not move until commit); fresh
    // text starts without runs and materializes on the first selection style
    this.sessionRuns = spec?.runs?.length
      ? spec.runs.map((r) => {
        const copy = pick(r);
        copy.text = r.text; // pick() yields style-only copies — restore text
        return copy;
      })
      : null;
    this.prevContent = ta.value;
    // the textarea is an invisible input surface — its font only sizes the
    // caret, so clamp it (audit ✗2: size×zoom used to blow the box out; the
    // visible glyphs come from the preview canvas, not this font)
    ta.style.fontSize = `${Math.min(72, Math.max(12, (spec?.size ?? 48) * this.viewport.zoom * 0.5))}px`;
    ta.style.color = 'transparent';
    ta.style.caretColor = '#fff';
    // visible exit — PS shows ✓/✗ in its options bar; we pin them just
    // above the text origin so the editor is never a shortcut-only trap
    const actions = document.createElement('div');
    actions.className = 'text-actions';
    if (start.y < 34) actions.style.top = '2px';
    const ok = document.createElement('button');
    ok.className = 'text-commit';
    ok.textContent = '✓';
    ok.title = '提交 (Ctrl+Enter)';
    ok.addEventListener('click', () => this.close(true));
    const cancel = document.createElement('button');
    cancel.className = 'text-cancel';
    cancel.textContent = '✕';
    cancel.title = '取消 (Esc)';
    cancel.addEventListener('click', () => this.close(false));
    actions.append(ok, cancel);
    overlay.append(actions);

    overlay.append(ta);

    host.append(overlay);
    this.overlay = overlay;
    this.textarea = ta;
    this.preview = preview;
    this.rasterize();
    ta.addEventListener('input', () => {
      this.syncRunsToEdit();
      this.rasterize();
    });
    ta.addEventListener('keydown', (e) => {
      // IME: Enter confirming a composition is typing, not a commit
      if (e.isComposing) return;
      // PS text-editing keys (helpx.adobe.com: "To create a new line of
      // text, press Enter"; commit = Ctrl/Cmd+Enter or the ✓ button):
      // bare Enter inserts a newline (the textarea default), Ctrl+Enter
      // commits, Esc cancels — same as the Compositor reference
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        e.stopPropagation();
        this.close(true);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        this.close(false);
      }
      // everything else bubbles: the app's shortcut handlers ignore typing
      // targets, and the textarea keeps native undo/copy/paste (PS-like)
    });
    // click outside commits — attached after this click's own mousedown has
    // fired (pointerdown runs first), or the overlay would close instantly.
    // The app chrome (options bar / toolbar / menubar / panels) is exempt:
    // PS keeps the editor open while you restyle from the options bar
    const outside = (ev: MouseEvent): void => {
      const t = ev.target as HTMLElement | null;
      if (!t || overlay.contains(t)) return;
      if (t.closest('#options-bar, #toolbar, #menubar, #layers-panel, #statusbar, .text-actions')) return;
      this.close(true);
      this.removeOutside();
    };
    setTimeout(() => window.addEventListener('mousedown', outside), 0);
    this.outsideHandler = outside;
    setTimeout(() => ta.focus(), 0);
  }

  private outsideHandler: ((ev: MouseEvent) => void) | null = null;

  private removeOutside(): void {
    if (this.outsideHandler) {
      window.removeEventListener('mousedown', this.outsideHandler);
      this.outsideHandler = null;
    }
  }

  /** Keeps sessionRuns aligned with the last textarea edit: a common
   *  prefix/suffix diff locates the replaced span, spliceRuns cuts its run
   *  coverage and lets inserted chars inherit the style at the edit's left
   *  edge (IME compositions land as one replacement — same path). */
  private syncRunsToEdit(): void {
    const ta = this.textarea;
    if (!ta) return;
    const next = ta.value;
    if (this.sessionRuns) {
      const prev = this.prevContent;
      let p = 0;
      while (p < prev.length && p < next.length && prev[p] === next[p]) p++;
      let s = 0;
      while (s < prev.length - p && s < next.length - p && prev[prev.length - 1 - s] === next[next.length - 1 - s]) s++;
      spliceRuns(this.sessionRuns, p, prev.length - s, next.slice(p, next.length - s));
    }
    this.prevContent = next;
  }

  /** sessionRuns for the spec — a single field-less run means "spec-level
   *  style everywhere" and is dropped. */
  private runsForSpec(): TextRun[] | undefined {
    const r = this.sessionRuns;
    if (!r || !r.length) return undefined;
    if (r.length === 1 && r[0].color === undefined && r[0].font === undefined && r[0].size === undefined) return undefined;
    return r;
  }

  private spec(): TextSpec {
    const editing = this.editingLayerId ? this.doc.layers.find((l) => l.id === this.editingLayerId)?.text : undefined;
    const content = this.textarea?.value ?? '';
    return {
      content,
      font: this.sessionStyle.font ?? editing?.font ?? '"Microsoft YaHei", system-ui, sans-serif',
      size: this.sessionStyle.size ?? editing?.size ?? 48,
      color: this.sessionStyle.color ?? this.fg(),
      align: this.sessionStyle.align ?? editing?.align ?? 'left',
      ...(this.sessionPath ? { path: this.sessionPath } : {}),
      ...(this.sessionStyle.direction ? { direction: this.sessionStyle.direction } : {}),
      ...(this.sessionStyle.bold !== null && this.sessionStyle.bold !== undefined && this.sessionStyle.bold ? { bold: true } : {}),
      ...(this.sessionStyle.italic !== null && this.sessionStyle.italic !== undefined && this.sessionStyle.italic ? { italic: true } : {}),
      ...(this.sessionStyle.underline ? { underline: true } : {}),
      ...(this.sessionStyle.strike ? { strike: true } : {}),
      ...(this.sessionWarp && (this.sessionWarp.bend !== 0 || this.sessionWarp.hDistort !== 0 || this.sessionWarp.vDistort !== 0)
        ? { warp: { style: this.sessionWarp.style, ...(this.sessionWarp.bend ? { bend: this.sessionWarp.bend } : {}), ...(this.sessionWarp.hDistort ? { hDistort: this.sessionWarp.hDistort } : {}), ...(this.sessionWarp.vDistort ? { vDistort: this.sessionWarp.vDistort } : {}) } }
        : {}),
      ...(this.boxW ? { boxW: Math.round(this.boxW) } : {}),
      ...(this.sessionStyle.lineHeight !== null && this.sessionStyle.lineHeight !== undefined ? { lineHeight: this.sessionStyle.lineHeight } : {}),
      ...(this.sessionStyle.letterSpacing !== null && this.sessionStyle.letterSpacing !== undefined ? { letterSpacing: this.sessionStyle.letterSpacing } : {}),
      originX: editing?.originX,
      originY: editing?.originY,
      runs: this.runsForSpec(),
    };
  }

  /** Rasterizes the current text spec to a doc-size canvas (text at origin). */
  rasterize(): HTMLCanvasElement | null {
    const m = this.doc.manifest;
    const ta = this.textarea;
    if (!m || !ta) return null;
    const spec = this.spec();
    if (!spec.content.trim()) {
      const pctx = this.preview!.getContext('2d')!;
      pctx.clearRect(0, 0, this.preview!.width, this.preview!.height);
      return null;
    }
    const cv = rasterizeTextToCanvas(spec, m.canvas.width, m.canvas.height, this.origin);

    // live preview: draw the raster into the overlay canvas at screen scale
    const p = this.preview!;
    const rect = this.viewport.canvas.getBoundingClientRect();
    p.width = rect.width;
    p.height = rect.height;
    const pctx = p.getContext('2d')!;
    pctx.clearRect(0, 0, p.width, p.height);
    pctx.drawImage(
      cv,
      this.viewport.panX, this.viewport.panY,
      m.canvas.width * this.viewport.zoom, m.canvas.height * this.viewport.zoom,
    );
    // size the textarea to the text block (boxed text clips to its box so
    // the caret stays over the wrapped column, PS-like); the box is clamped
    // to the visible canvas so a large size or a right/bottom origin can
    // never spill it out of the host (audit ✗2)
    const lineH = spec.size * (spec.lineHeight ?? 1.25) * this.viewport.zoom;
    ta.style.lineHeight = `${Math.max(14, lineH)}px`;
    const host = this.overlay!;
    const availW = Math.max(60, p.width - 20 - host.offsetLeft);
    const availH = Math.max(28, p.height - host.offsetTop);
    const wantW = this.boxW ? Math.max(80, this.boxW * this.viewport.zoom) : Math.max(200, p.width - 20);
    ta.style.width = `${Math.ceil(Math.min(wantW, availW))}px`;
    ta.style.height = `${Math.ceil(Math.min(Math.max(28, spec.content.split('\n').length * lineH), availH))}px`;
    return cv;
  }

  close(commit: boolean): void {
    if (!this.active) return;
    this.removeOutside();
    const raster = commit ? this.rasterize() : null;
    const spec = this.spec();
    // persist the origin so re-editing re-rasterizes at the same spot
    spec.originX = Math.round(this.origin.x);
    spec.originY = Math.round(this.origin.y);
    this.overlay?.remove();
    this.overlay = null;
    this.textarea = null;
    this.preview = null;
    this.sessionRuns = null;
    this.prevContent = '';
    this.sessionWarp = null;
    this.active = false;
    const m = this.doc.manifest;
    if (!m) return;

    if (commit && raster && spec.content.trim()) {
      const dataUrl = raster.toDataURL('image/png');
      const editing = this.editingLayerId;
      void this.doc.backendDir().then(async (dir) => {
        if (!dir) return;
        if (editing) {
          // re-edit commits a NEW immutable raster (imageFile swap) — the
          // in-place overwrite used to leave undo showing edited pixels
          const layer = this.doc.layers.find((l) => l.id === editing);
          if (layer) {
            const fid = (crypto.randomUUID instanceof Function ? crypto.randomUUID() : `${Date.now()}-t`).slice(0, 8);
            const rel = `images/${editing}.${fid}.png`;
            await this.doc.backendWriteImage(rel, dataUrl);
            this.doc.attachAsset(rel, dataUrl);
            const before = this.doc.snapshot();
            layer.text = spec;
            layer.imageFile = rel;
            this.doc.pushManifestHistory(before, '编辑文字');
            this.doc.recompose();
          }
        } else {
          const id = (crypto.randomUUID instanceof Function ? crypto.randomUUID() : `${Date.now()}-t`).slice(0, 8);
          const rel = `images/${id}.png`;
          await this.doc.backendWriteImage(rel, dataUrl);
          this.doc.attachAsset(rel, dataUrl);
          const before = this.doc.snapshot();
          m.layers.push({
            id, name: `文字 — ${spec.content.slice(0, 8)}`, kind: 'image', imageFile: rel,
            transform: { x: 0, y: 0, width: m.canvas.width, height: m.canvas.height },
            text: spec,
          });
          this.doc.pushManifestHistory(before, '新建文字');
          this.doc.activeLayerId = id;
          this.doc.recompose();
        }
        this.onDone();
      }).catch(() => this.onDone());
    } else {
      this.onDone();
    }
    this.editingLayerId = null;
  }
}
