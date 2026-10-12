/**
 * Type tool (T): click places a paragraph box; an inline textarea overlays
 * the canvas at document coords with live fillText preview; Enter commits a
 * NEW image layer whose pixels are the rasterized text (plus `text` metadata
 * for re-editing), Esc cancels. Re-edit: double-click a text layer's row.
 * Rasterization happens once at commit — the engine just renders a PNG.
 */
import type { TextSpec } from '../../src/types.js';
import type { DocumentModel } from './document.js';
import type { Viewport } from './viewport.js';

export class TextTool {
  active = false;
  private overlay: HTMLDivElement | null = null;
  private textarea: HTMLTextAreaElement | null = null;
  private preview: HTMLCanvasElement | null = null;
  private origin = { x: 0, y: 0 };
  private editingLayerId: string | null = null;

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
    this.origin = { x: docX, y: docY };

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
    ta.placeholder = '输入文字… Enter 提交 / Esc 取消';
    const spec = editingLayerId ? this.doc.layers.find((l) => l.id === editingLayerId)?.text : undefined;
    ta.value = spec?.content ?? '';
    ta.style.fontSize = `${Math.max(12, (spec?.size ?? 48) * this.viewport.zoom * 0.5)}px`;
    ta.style.color = 'transparent';
    ta.style.caretColor = '#fff';
    overlay.append(ta);

    host.append(overlay);
    this.overlay = overlay;
    this.textarea = ta;
    this.preview = preview;
    this.rasterize();
    ta.addEventListener('input', () => this.rasterize());
    ta.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        this.close(true);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        this.close(false);
      }
    });
    // click outside commits
    const outside = (ev: MouseEvent): void => {
      if (!overlay.contains(ev.target as Node)) {
        this.close(true);
        window.removeEventListener('mousedown', outside);
      }
    };
    window.addEventListener('mousedown', outside);
    setTimeout(() => ta.focus(), 0);
  }

  private spec(): TextSpec {
    const editing = this.editingLayerId ? this.doc.layers.find((l) => l.id === this.editingLayerId)?.text : undefined;
    return {
      content: this.textarea?.value ?? '',
      font: editing?.font ?? '"Microsoft YaHei", system-ui, sans-serif',
      size: editing?.size ?? 48,
      color: this.fg(),
      align: 'left',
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
    const cv = document.createElement('canvas');
    cv.width = m.canvas.width;
    cv.height = m.canvas.height;
    const ctx = cv.getContext('2d')!;
    ctx.fillStyle = `rgb(${spec.color.join(',')})`;
    ctx.font = `${spec.size}px ${spec.font}`;
    ctx.textBaseline = 'top';
    // simple greedy wrap at canvas width
    const maxW = m.canvas.width - this.origin.x;
    const lines: string[] = [];
    for (const para of spec.content.split('\n')) {
      let line = '';
      for (const ch of para) {
        if (ctx.measureText(line + ch).width > maxW && line) {
          lines.push(line);
          line = ch;
        } else {
          line += ch;
        }
      }
      lines.push(line);
    }
    lines.forEach((ln, i) => ctx.fillText(ln, this.origin.x, this.origin.y + i * spec.size * 1.25));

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
    ta.style.height = `${Math.max(28, lines.length * lineH)}px`;
    return cv;
  }

  close(commit: boolean): void {
    if (!this.active) return;
    const raster = commit ? this.rasterize() : null;
    const spec = this.spec();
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
