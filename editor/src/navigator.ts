/**
 * Navigator minimap + rulers/guides + command palette + fullscreen — the M5
 * workspace furniture. All session-light: guides persist additively in the
 * manifest (`guides[]`), everything else is viewport state.
 */
import type { DocumentModel } from './document.js';
import type { Viewport } from './viewport.js';

/** Navigator: bottom-right minimap with a draggable viewport rectangle,
 *  a zoom slider and a percentage readout (PS's navigator — ✗19). */
export class Navigator {
  private readonly canvas: HTMLCanvasElement;
  private readonly pct: HTMLSpanElement;
  private dragging = false;

  constructor(
    private readonly doc: DocumentModel,
    private readonly viewport: Viewport,
    private readonly host: HTMLElement,
    private readonly redraw: () => void,
  ) {
    const wrap = document.createElement('div');
    wrap.className = 'navigator-wrap';
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'navigator';
    this.canvas.width = 168;
    this.canvas.height = 128;
    wrap.append(this.canvas);
    const zoomRow = document.createElement('div');
    zoomRow.className = 'navigator-zoom';
    const slider = document.createElement('input');
    slider.type = 'range';
    slider.min = '2';
    slider.max = '3200';
    slider.value = String(Math.round(this.viewport.zoom * 100));
    slider.title = '缩放';
    this.pct = document.createElement('span');
    this.pct.textContent = `${Math.round(this.viewport.zoom * 100)}%`;
    slider.addEventListener('input', () => {
      this.viewport.setZoom(Number(slider.value) / 100);
      this.redraw();
    });
    zoomRow.append(slider, this.pct);
    wrap.append(zoomRow);
    host.append(wrap);
    this.canvas.addEventListener('pointerdown', (e) => {
      this.dragging = true;
      this.canvas.setPointerCapture(e.pointerId);
      this.jump(e);
    });
    this.canvas.addEventListener('pointermove', (e) => {
      if (this.dragging) this.jump(e);
    });
    this.canvas.addEventListener('pointerup', () => (this.dragging = false));
  }

  private jump(e: PointerEvent): void {
    const m = this.doc.manifest;
    if (!m) return;
    const rect = this.canvas.getBoundingClientRect();
    const scale = Math.min(rect.width / m.canvas.width, rect.height / m.canvas.height);
    const docX = (e.clientX - rect.left - (rect.width - m.canvas.width * scale) / 2) / scale;
    const docY = (e.clientY - rect.top - (rect.height - m.canvas.height * scale) / 2) / scale;
    const center = this.viewport.toScreen(docX, docY);
    this.viewport.panBy(this.viewport.widthHalf - center.x, this.viewport.heightHalf - center.y);
    this.redraw();
  }

  draw(): void {
    const m = this.doc.manifest;
    const ctx = this.canvas.getContext('2d')!;
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    ctx.fillStyle = '#1b1b1b';
    ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
    // keep the slider/readout in step with wheel/keyboard zooming
    const row = this.pct.parentElement;
    if (row) {
      const slider = row.querySelector('input') as HTMLInputElement | null;
      const pctNow = `${Math.round(this.viewport.zoom * 100)}%`;
      if (this.pct.textContent !== pctNow) {
        this.pct.textContent = pctNow;
        if (slider && document.activeElement !== slider) slider.value = String(Math.round(this.viewport.zoom * 100));
      }
    }
    if (!m || !this.doc.composite) return;
    const scale = Math.min(this.canvas.width / m.canvas.width, this.canvas.height / m.canvas.height);
    const w = m.canvas.width * scale;
    const h = m.canvas.height * scale;
    const ox = (this.canvas.width - w) / 2;
    const oy = (this.canvas.height - h) / 2;
    ctx.drawImage(this.doc.composite, ox, oy, w, h);
    // viewport rectangle
    const tl = this.viewport.toDoc(0, 0);
    const br = this.viewport.toDoc(this.viewport.widthHalf * 2, this.viewport.heightHalf * 2);
    ctx.strokeStyle = '#1473e6';
    ctx.lineWidth = 1;
    ctx.strokeRect(
      ox + tl.x * scale,
      oy + tl.y * scale,
      (br.x - tl.x) * scale,
      (br.y - tl.y) * scale,
    );
  }
}

/** Rulers along the top/left canvas edges with draggable guides. */
export class Rulers {
  guides: Array<{ axis: 'horizontal' | 'vertical'; position: number }> = [];
  visible = true;
  private dragging: { axis: 'horizontal' | 'vertical' } | null = null;

  constructor(
    private readonly doc: DocumentModel,
    private readonly viewport: Viewport,
    private readonly host: HTMLElement,
    private readonly onChanged: () => void,
  ) {
    const canvas = document.createElement('canvas');
    canvas.className = 'guides-layer';
    host.append(canvas);
    this.layer = canvas;

    host.addEventListener('pointerdown', (e) => {
      if (!this.visible || !this.doc.manifest) return;
      const rect = host.getBoundingClientRect();
      const inTopStrip = e.clientY - rect.top < 18;
      const inLeftStrip = e.clientX - rect.left < 18;
      // 1) grab an existing guide (PS: guides are directly draggable, no
      //    modifier). Capture + stopPropagation keeps the canvas tools from
      //    starting a stroke on the same press.
      const hit = this.guideAt(e.clientX - rect.left, e.clientY - rect.top);
      if (hit) {
        e.stopPropagation();
        this.draggingExisting = hit;
        this.dragging = { axis: hit.axis };
        host.setPointerCapture(e.pointerId);
        return;
      }
      // 2) Alt+drag out of a ruler strip creates a guide (the classic PS
      //    gesture; 视图 › 新建参考线… is its discoverable twin — audit ✗30)
      if (!e.altKey || (!inTopStrip && !inLeftStrip)) return;
      e.stopPropagation();
      this.dragging = { axis: inTopStrip ? 'horizontal' : 'vertical' };
      host.setPointerCapture(e.pointerId);
      this.updateDrag(e);
    }, { capture: true });
    host.addEventListener('pointermove', (e) => {
      if (this.draggingExisting) {
        const p = this.viewport.toDoc(e.offsetX, e.offsetY);
        this.draggingExisting.position = this.draggingExisting.axis === 'horizontal' ? p.y : p.x;
        this.onChanged();
        return;
      }
      if (this.dragging) this.updateDrag(e);
    });
    host.addEventListener('pointerup', (e) => {
      if (this.draggingExisting) {
        // dropped back inside a ruler strip = delete (PS semantics, ✗31)
        const rect = host.getBoundingClientRect();
        const inStrip = this.draggingExisting.axis === 'horizontal'
          ? e.clientY - rect.top < 18
          : e.clientX - rect.left < 18;
        if (inStrip) this.guides = this.guides.filter((g) => g !== this.draggingExisting);
        this.draggingExisting = null;
        this.dragging = null;
        this.writeManifest();
        this.onChanged();
        return;
      }
      if (this.dragging) {
        this.dragging = null;
        this.persistGuides();
        this.onChanged();
      }
    });
  }

  private layer: HTMLCanvasElement;
  private draggingExisting: { axis: 'horizontal' | 'vertical'; position: number } | null = null;

  /** Screen-space hit test against the drawn guides (±4px). */
  private guideAt(sx: number, sy: number): { axis: 'horizontal' | 'vertical'; position: number } | null {
    for (const g of this.allGuides()) {
      if (g.axis === 'horizontal') {
        const y = this.viewport.toScreen(0, g.position).y;
        if (Math.abs(y - sy) <= 4) return g;
      } else {
        const x = this.viewport.toScreen(g.position, 0).x;
        if (Math.abs(x - sx) <= 4) return g;
      }
    }
    return null;
  }

  /** 视图 › 新建参考线… (audit ✗30: creation without the hidden gesture). */
  addGuide(axis: 'horizontal' | 'vertical', position: number): void {
    this.guides = [...this.guides, { axis, position: Math.round(position) }];
    this.writeManifest();
    this.onChanged();
  }

  clearGuides(): void {
    this.guides = [];
    this.pending = [];
    this.writeManifest();
    this.onChanged();
  }

  private updateDrag(e: PointerEvent): void {
    if (!this.dragging) return;
    const p = this.viewport.toDoc(e.offsetX, e.offsetY);
    if (!this.pending) this.pending = [];
    const existing = this.pending.find((g) => g.axis === this.dragging!.axis);
    const guide = existing ?? { axis: this.dragging.axis, position: 0 };
    guide.position = this.dragging.axis === 'horizontal' ? p.y : p.x;
    if (!existing) this.pending.push(guide);
    this.onChanged();
  }

  private pending: Array<{ axis: 'horizontal' | 'vertical'; position: number }> = [];

  /** live guide list = persisted + in-drag */
  allGuides(): Array<{ axis: 'horizontal' | 'vertical'; position: number }> {
    return [...this.guides, ...(this.pending ?? [])];
  }

  /** A finished drag ADDS its guide (audit ✗31: this used to replace the
   *  whole set — one new guide erased every existing one). */
  private persistGuides(): void {
    for (const p of this.pending ?? []) {
      // collapse a near-duplicate on the same axis (re-drop in place)
      const near = this.guides.find((g) => g.axis === p.axis && Math.abs(g.position - p.position) < 1);
      if (near) near.position = p.position;
      else this.guides = [...this.guides, { ...p }];
    }
    this.pending = [];
    this.writeManifest();
  }

  private writeManifest(): void {
    const m = this.doc.manifest;
    if (!m) return;
    m.guides = this.guides.map((g, i) => ({ id: `guide-${i}`, ...g }));
  }

  drawRulers(ctx: CanvasRenderingContext2D): void {
    if (!this.visible || !this.doc.manifest) return;
    const m = this.doc.manifest;
    // guides over the canvas
    ctx.save();
    ctx.strokeStyle = 'rgba(0,180,255,0.8)';
    ctx.lineWidth = 1;
    for (const g of this.allGuides()) {
      ctx.beginPath();
      if (g.axis === 'horizontal') {
        const y = this.viewport.toScreen(0, g.position).y;
        ctx.moveTo(0, y + 0.5);
        ctx.lineTo(ctx.canvas.width, y + 0.5);
      } else {
        const x = this.viewport.toScreen(g.position, 0).x;
        ctx.moveTo(x + 0.5, 0);
        ctx.lineTo(x + 0.5, ctx.canvas.height);
      }
      ctx.stroke();
    }
    ctx.restore();
    // ruler strips
    ctx.save();
    ctx.fillStyle = 'rgba(37,37,37,0.92)';
    ctx.fillRect(0, 0, ctx.canvas.width, 18);
    ctx.fillRect(0, 0, 18, ctx.canvas.height);
    ctx.fillStyle = '#8f8f8f';
    ctx.font = '9px system-ui';
    const stepDoc = this.viewport.zoom > 4 ? 10 : this.viewport.zoom > 1 ? 50 : 100;
    const tl = this.viewport.toDoc(0, 0);
    const br = this.viewport.toDoc(ctx.canvas.width, ctx.canvas.height);
    for (let x = Math.floor(tl.x / stepDoc) * stepDoc; x < br.x; x += stepDoc) {
      const sx = this.viewport.toScreen(x, 0).x;
      ctx.fillRect(sx, 12, 1, 6);
      if (x % (stepDoc * 5) === 0) ctx.fillText(String(x), sx + 2, 9);
    }
    for (let y = Math.floor(tl.y / stepDoc) * stepDoc; y < br.y; y += stepDoc) {
      const sy = this.viewport.toScreen(0, y).y;
      ctx.fillRect(12, sy, 6, 1);
      if (y % (stepDoc * 5) === 0) {
        ctx.save();
        ctx.translate(9, sy - 2);
        ctx.rotate(-Math.PI / 2);
        ctx.fillText(String(y), 0, 0);
        ctx.restore();
      }
    }
    ctx.restore();
  }

  toggle(): void {
    this.visible = !this.visible;
    this.onChanged();
  }
}

export interface PaletteCommand {
  label: string;
  run(): void;
}

/** Ctrl+K command palette with substring filtering. */
export class CommandPalette {
  private wrap: HTMLElement | null = null;

  constructor(private readonly getCommands: () => PaletteCommand[]) {}

  open(): void {
    if (this.wrap) return;
    const commands = this.getCommands();
    const wrap = document.createElement('div');
    wrap.className = 'dialog-wrap palette-wrap';
    const box = document.createElement('div');
    box.className = 'dialog palette';
    box.innerHTML = `<input id="palette-input" placeholder="输入命令…" autofocus><div id="palette-list"></div>`;
    wrap.append(box);
    document.body.append(wrap);
    this.wrap = wrap;
    const input = box.querySelector('#palette-input') as HTMLInputElement;
    const list = box.querySelector('#palette-list') as HTMLElement;
    let filtered = commands;
    const renderList = (): void => {
      list.replaceChildren(
        ...filtered.slice(0, 12).map((c, i) => {
          const row = document.createElement('div');
          row.className = 'palette-row' + (i === 0 ? ' active' : '');
          row.textContent = c.label;
          row.addEventListener('click', () => {
            c.run();
            this.close();
          });
          return row;
        }),
      );
    };
    renderList();
    input.addEventListener('input', () => {
      const q = input.value.trim().toLowerCase();
      filtered = q ? commands.filter((c) => c.label.toLowerCase().includes(q)) : commands;
      renderList();
    });
    input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Escape') this.close();
      if (e.key === 'Enter') {
        const first = filtered[0];
        if (first) {
          first.run();
          this.close();
        }
      }
    });
    input.focus();
    wrap.addEventListener('pointerdown', (e) => {
      if (e.target === wrap) this.close();
    });
  }

  close(): void {
    this.wrap?.remove();
    this.wrap = null;
  }
}

export function toggleFullscreen(): void {
  if (document.fullscreenElement) void document.exitFullscreen();
  else void document.documentElement.requestFullscreen();
}
