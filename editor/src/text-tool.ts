/**
 * Type tool (T): click places a paragraph box; an inline textarea overlays
 * the canvas at document coords with live fillText preview; Enter commits a
 * NEW image layer whose pixels are the rasterized text (plus `text` metadata
 * for re-editing), Esc cancels. Re-edit: double-click a text layer's row.
 * Rasterization happens once at commit — the engine just renders a PNG.
 */
import type { TextRun, TextSpec } from '../../src/types.js';
import type { DocumentModel } from './document.js';
import type { Viewport } from './viewport.js';

/** Resolved per-line style: run values falling back to the spec level. */
export interface LineStyle {
  color: [number, number, number];
  font: string;
  size: number;
}

/** Re-aligns a spec's runs to edited content, line by line: each new line
 *  inherits the style of the old run covering the same line index's first
 *  character; new lines fall back to `fallback`. Returns line-level runs. */
export function alignRunsToContent(
  old: TextSpec,
  content: string,
  fallback: [number, number, number],
): TextRun[] {
  const oldLines = old.content.split('\n');
  const lineStart: number[] = [];
  let acc = 0;
  for (const l of oldLines) {
    lineStart.push(acc);
    acc += l.length + 1; // +1 newline
  }
  const runAt = (charIdx: number): TextRun | undefined => {
    let idx = 0;
    for (const run of old.runs ?? []) {
      if (charIdx >= idx && charIdx < idx + run.text.length) return run;
      idx += run.text.length;
    }
    return undefined;
  };
  return content.split('\n').map((line, i) => {
    const run = i < oldLines.length ? runAt(lineStart[i]) : undefined;
    return { text: line + (i < content.split('\n').length - 1 ? '\n' : ''), color: run?.color ?? fallback };
  });
}

/** Shared text rasterizer — the type tool's live preview, its commit, and the
 *  runs dialog's re-rasterization all draw through here. Lines wrap greedily
 *  at the canvas edge; every display line carries its source line's style. */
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
  const styleOf = (lineIdx: number): LineStyle => {
    const specStyle = { color: spec.color, font: spec.font, size: spec.size };
    if (!spec.runs) return specStyle;
    // find the run covering this line's first character in the content
    const lines = spec.content.split('\n');
    let charIdx = 0;
    for (let i = 0; i < lineIdx; i++) charIdx += lines[i].length + 1;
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
  };
  const lines = spec.content.split('\n');
  let y = oy;
  for (let i = 0; i < lines.length; i++) {
    const st = styleOf(i);
    ctx.fillStyle = `rgb(${st.color.join(',')})`;
    ctx.font = `${st.size}px ${st.font}`;
    const maxW = W - ox;
    let line = '';
    const emit = (text: string): void => {
      if (text) ctx.fillText(text, ox, y);
      y += st.size * 1.25;
    };
    if (!lines[i]) {
      emit('');
      continue;
    }
    for (const ch of lines[i]) {
      if (ctx.measureText(line + ch).width > maxW && line) {
        emit(line);
        line = ch;
      } else {
        line += ch;
      }
    }
    emit(line);
  }
  return cv;
}

export class TextTool {
  active = false;
  private overlay: HTMLDivElement | null = null;
  private textarea: HTMLTextAreaElement | null = null;
  private preview: HTMLCanvasElement | null = null;
  private origin = { x: 0, y: 0 };
  private editingLayerId: string | null = null;
  /** dev/test inspection: which layer is being edited */
  get editingTarget(): string | null {
    return this.editingLayerId;
  }
  /** options-bar overrides for the CURRENT session (font/size from the
   *  text options bar; a fresh open picks them up, edits apply live) */
  sessionStyle: { font: string | null; size: number | null; color: [number, number, number] | null } = { font: null, size: null, color: null };

  /** Options-bar hook: applies font/size/color to the live session (if one
   *  is open) and remembers them for the next text. */
  applyOptions(opts: { font?: string; size?: number; color?: [number, number, number] }): void {
    if (opts.font !== undefined) this.sessionStyle.font = opts.font;
    if (opts.size !== undefined) this.sessionStyle.size = Math.max(4, Math.min(500, opts.size));
    if (opts.color !== undefined) this.sessionStyle.color = opts.color;
    if (this.active) this.rasterize();
  }

  constructor(
    private readonly doc: DocumentModel,
    private readonly viewport: Viewport,
    private readonly fg: () => [number, number, number],
    private readonly onDone: () => void,
  ) {}

  pointerDown(docX: number, docY: number): void {
    if (this.active) return;
    this.open(docX, docY, null);
  }

  /** Opens the editor at doc coords; editingLayerId replaces that layer. */
  open(docX: number, docY: number, editingLayerId: string | null): void {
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
    // the options bar reflects the session: edited spec's font/size, or the
    // remembered bar values for fresh text
    const seed = editingLayerId ? this.doc.layers.find((l) => l.id === editingLayerId)?.text : undefined;
    this.sessionStyle.font = seed?.font ?? this.sessionStyle.font;
    this.sessionStyle.size = seed?.size ?? this.sessionStyle.size;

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
    ta.placeholder = '输入文字… Enter 提交 / Shift+Enter 换行 / Esc 取消';
    const spec = editingLayerId ? this.doc.layers.find((l) => l.id === editingLayerId)?.text : undefined;
    ta.value = spec?.content ?? '';
    ta.style.fontSize = `${Math.max(12, (spec?.size ?? 48) * this.viewport.zoom * 0.5)}px`;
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
    ok.title = '提交 (Enter)';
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
    ta.addEventListener('input', () => this.rasterize());
    ta.addEventListener('keydown', (e) => {
      // IME: Enter confirming a composition is typing, not a commit
      if (e.isComposing) return;
      if (e.key === 'Enter' && !e.shiftKey) {
        // bare or Ctrl+Enter commits (PS habit); Shift+Enter falls through
        // to the textarea's own newline insert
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
    // fired (pointerdown runs first), or the overlay would close instantly
    const outside = (ev: MouseEvent): void => {
      if (!overlay.contains(ev.target as Node)) {
        this.close(true);
        this.removeOutside();
      }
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

  private spec(): TextSpec {
    const editing = this.editingLayerId ? this.doc.layers.find((l) => l.id === this.editingLayerId)?.text : undefined;
    const content = this.textarea?.value ?? '';
    return {
      content,
      font: this.sessionStyle.font ?? editing?.font ?? '"Microsoft YaHei", system-ui, sans-serif',
      size: this.sessionStyle.size ?? editing?.size ?? 48,
      color: this.sessionStyle.color ?? this.fg(),
      align: 'left',
      originX: editing?.originX,
      originY: editing?.originY,
      runs: editing?.runs ? alignRunsToContent(editing, content, this.fg()) : undefined,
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
    // size the textarea to the text block
    const lineH = spec.size * 1.25 * this.viewport.zoom;
    ta.style.width = `${Math.max(200, p.width - 20)}px`;
    ta.style.height = `${Math.max(28, spec.content.split('\n').length * lineH)}px`;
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
    this.active = false;
    const m = this.doc.manifest;
    if (!m) return;

    if (commit && raster && spec.content.trim()) {
      const dataUrl = raster.toDataURL('image/png');
      const editing = this.editingLayerId;
      void this.doc.backendDir().then(async (dir) => {
        if (!dir) return;
        if (editing) {
          // re-rasterize: overwrite the layer's pixels, keep id/transform
          const layer = this.doc.layers.find((l) => l.id === editing);
          if (layer?.imageFile) {
            await this.doc.writeLayerPixels(editing, dataUrl);
            const before = this.doc.snapshot();
            layer.text = spec;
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
