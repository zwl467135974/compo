/**
 * Layers panel — PS layout: topmost layer first (manifest stores bottom-to-top
 * and the panel renders reversed). Selection, visibility, rename, drag
 * reorder, opacity/blend for the active layer.
 *
 * A drag shows the line the rows land on: a gap between two rows, and over the
 * top of a clipping stack one of its two sides — nearer the row above, above
 * the stack unclipped; nearer the stack, clipped into it. The rule itself is
 * src/clip-stack.ts, shared with the op channel.
 */
import { BLEND_MODES } from '../../src/types.js';
import { dropLayers, stackUnder } from '../../src/clip-stack.js';
import { planMergeDown } from '../../src/merge-down.js';
import { showContextMenu, type MenuItem } from './context-menu.js';
import { edgeScrollDelta } from './drag-scroll.js';
import type { DocumentModel } from './document.js';

/** A drag held this near the list's top or bottom scrolls it that way, up to
 *  this many pixels a frame at the very edge. */
const DRAG_EDGE = 40;
const DRAG_SPEED = 18;

/** Where a drop puts rows: directly above `above` (null: at the bottom of the
 *  list), and — over a clipping stack — which side of the gap it came down on. */
export interface DropGap {
  above: string | null;
  side: 'join' | 'above' | null;
}

/** PS blend-mode families (audit ✗34): every engine mode gets its Chinese
 *  label, grouped exactly like Photoshop's dropdown. */
export const BLEND_GROUPS: ReadonlyArray<{ label: string; modes: ReadonlyArray<{ id: string; label: string }> }> = [
  { label: '基础', modes: [{ id: 'normal', label: '正常' }, { id: 'dissolve', label: '溶解' }] },
  { label: '变暗', modes: [
    { id: 'darken', label: '变暗' }, { id: 'multiply', label: '正片叠底' },
    { id: 'color-burn', label: '颜色加深' }, { id: 'linear-burn', label: '线性加深' },
    { id: 'darker-color', label: '深色' },
  ] },
  { label: '变亮', modes: [
    { id: 'lighten', label: '变亮' }, { id: 'screen', label: '滤色' },
    { id: 'color-dodge', label: '颜色减淡' }, { id: 'linear-dodge', label: '线性减淡' },
    { id: 'lighter-color', label: '浅色' },
  ] },
  { label: '叠加', modes: [
    { id: 'overlay', label: '叠加' }, { id: 'soft-light', label: '柔光' },
    { id: 'hard-light', label: '强光' }, { id: 'vivid-light', label: '亮光' },
    { id: 'linear-light', label: '线性光' }, { id: 'pin-light', label: '点光' },
    { id: 'hard-mix', label: '实色混合' },
  ] },
  { label: '差值', modes: [
    { id: 'difference', label: '差值' }, { id: 'exclusion', label: '排除' },
    { id: 'subtract', label: '减去' }, { id: 'divide', label: '划分' },
  ] },
  { label: '颜色', modes: [
    { id: 'hue', label: '色相' }, { id: 'saturation', label: '饱和度' },
    { id: 'color', label: '颜色' }, { id: 'luminosity', label: '明度' },
  ] },
];

/** id → Chinese label (undo captions reuse this). */
export const BLEND_LABELS: Record<string, string> = Object.fromEntries(
  BLEND_GROUPS.flatMap((g) => g.modes.map((m) => [m.id, m.label])),
);

export interface PanelActions {
  addAdjustment(kind: string): void;
  groupLayers(): void;
  ungroupLayer(): void;
  mergeDown(): void;
  toggleClip(): void;
  openEffects(): void;
  openAdjustment(layerId: string): void;
  openTextEditor(layerId: string): void;
  openShapeEditor(layerId: string): void;
  toggleMaskTarget(): void;
  isMaskTarget(): boolean;
  /** Ctrl+click a thumbnail: the layer's pixels become the selection (✗51). */
  selectionFromLayer(layerId: string): void;
  /** Double-click a solid layer's thumbnail: its colour (the iteration list's 3.8). */
  openSolidEditor(layerId: string): void;
  /** 图层 › 配方… — what made a layer, as the op batch that makes it again (the iteration list's 3.10). */
  openRecipe(layerId: string): void;
}

export class LayersPanel {
  private readonly list: HTMLElement;
  private readonly opacityRange: HTMLInputElement;
  private readonly opacityValue: HTMLElement;
  private readonly fillRange: HTMLInputElement;
  private readonly fillValue: HTMLElement;
  private readonly blendSelect: HTMLSelectElement;
  private opacityBefore: string | null = null;
  private fillBefore: string | null = null;
  /** collapsed group ids — session state, PS groups fold (✗40) */
  private collapsedGroups = new Set<string>();
  /** thumbnail decodes were queued during the last rebuild */
  private thumbsPending = false;
  private thumbRefreshTimer: number | null = null;
  /** the line a drag shows, where the dragged rows would land */
  private readonly dropLine: HTMLElement;
  /** the rows a drag of this list carries, from `dragstart` to the drop */
  private dragging: string[] | null = null;
  /** a drag's last pointer height and Alt state, and the frame its edge
   *  scrolling waits for — while the pointer sits in an edge band the list
   *  scrolls under it and the line follows rows it did not move over */
  private dragPoint: { y: number; alt: boolean } | null = null;
  private dragScrollFrame: number | null = null;
  /** an eye swipe under way: the state every eye passed gets, the snapshot
   *  its one undo step returns to, and the last row it reached */
  private swipe: { visible: boolean; before: string; last: number } | null = null;

  constructor(
    private readonly doc: DocumentModel,
    private readonly onDuplicate: (ids: string[], gap?: DropGap) => void,
    private readonly onDelete: (ids: string[]) => void,
    private readonly actions: PanelActions,
  ) {
    this.list = document.getElementById('layer-list')!;
    this.opacityRange = document.getElementById('opacity-range') as HTMLInputElement;
    this.opacityValue = document.getElementById('opacity-value')!;
    this.fillRange = document.getElementById('fill-range') as HTMLInputElement;
    this.fillValue = document.getElementById('fill-value')!;
    this.blendSelect = document.getElementById('blend-select') as HTMLSelectElement;
    this.dropLine = document.createElement('div');
    this.dropLine.id = 'layer-drop-line';
    this.dropLine.hidden = true;

    for (const group of BLEND_GROUPS) {
      const og = document.createElement('optgroup');
      og.label = group.label;
      for (const mode of group.modes) {
        const option = document.createElement('option');
        option.value = mode.id;
        option.textContent = mode.label;
        og.append(option);
      }
      this.blendSelect.append(og);
    }

    this.opacityRange.addEventListener('pointerdown', () => {
      this.opacityBefore = this.doc.snapshot();
    });
    this.opacityRange.addEventListener('input', () => this.applyOpacity());
    this.opacityRange.addEventListener('change', () => {
      // one history entry per slider interaction — PS never saves on its own
      if (this.opacityBefore !== null) {
        this.doc.pushManifestHistory(this.opacityBefore, '调整不透明度');
        this.opacityBefore = null;
      }
    });
    this.fillRange.addEventListener('pointerdown', () => {
      this.fillBefore = this.doc.snapshot();
    });
    this.fillRange.addEventListener('input', () => this.applyFill());
    this.fillRange.addEventListener('change', () => {
      if (this.fillBefore !== null) {
        this.doc.pushManifestHistory(this.fillBefore, '调整填充');
        this.fillBefore = null;
      }
    });
    this.blendSelect.addEventListener('change', () => {
      const layer = this.doc.activeLayer();
      if (!layer) return;
      const before = this.doc.snapshot();
      this.applyBlend();
      this.doc.pushManifestHistory(before, '切换混合模式');
    });

    // the selection, or the active layer alone, is what these work on — as
    // Photoshop's Duplicate and Delete do with layers selected
    document.getElementById('btn-duplicate')!.addEventListener('click', () => {
      const ids = this.workedIds();
      if (ids.length) onDuplicate(ids);
    });
    document.getElementById('btn-delete')!.addEventListener('click', () => {
      const ids = this.workedIds();
      if (ids.length) onDelete(ids);
    });

    // v2 structure actions
    const adjSel = document.getElementById('btn-add-adjustment') as HTMLSelectElement;
    adjSel.addEventListener('change', () => {
      if (adjSel.value) {
        this.actions.addAdjustment(adjSel.value);
        adjSel.value = '';
      }
    });
    document.getElementById('btn-group')!.addEventListener('click', () => this.actions.groupLayers());
    document.getElementById('btn-ungroup')!.addEventListener('click', () => this.actions.ungroupLayer());
    document.getElementById('btn-clip')!.addEventListener('click', () => this.actions.toggleClip());
    document.getElementById('btn-fx')!.addEventListener('click', () => this.actions.openEffects());
    const maskBtn = document.getElementById('btn-mask-paint')!;
    maskBtn.addEventListener('click', () => this.actions.toggleMaskTarget());

    // a drag of this list's rows: the list follows it and shows the line it lands on
    this.list.addEventListener('dragover', (e) => this.followDrag(e));
    this.list.addEventListener('drop', (e) => this.dropAt(e));
    this.list.addEventListener('dragleave', (e) => {
      if (!this.list.contains(e.relatedTarget as Node | null)) {
        this.hideDropLine();
        this.stopDragScroll();
      }
    });
    window.addEventListener('dragend', () => {
      this.hideDropLine();
      this.stopDragScroll();
      this.dragging = null;
    });
    // an eye swipe runs on past its own row: every eye the pointer passes takes its state
    window.addEventListener('pointermove', (e) => this.swipeTo(e));
    window.addEventListener('pointerup', () => this.endSwipe());
    window.addEventListener('pointercancel', () => this.endSwipe());
  }

  /** The layers a panel action works on: the rows selected, or the active one. */
  private workedIds(): string[] {
    if (this.doc.selectedIds.size) return [...this.doc.selectedIds];
    return this.doc.activeLayerId ? [this.doc.activeLayerId] : [];
  }

  /** The panel's rows, top first. */
  private rows(): HTMLElement[] {
    return [...this.list.querySelectorAll(':scope > .layer-row')] as HTMLElement[];
  }

  /**
   * Where a release at `clientY` lands. A gap is the one a release nearer
   * the row under the pointer names — its top half, the gap above it; its
   * bottom half, the gap under it — and each gap is anchored on the layer the
   * rows come to lie directly above (`src/clip-stack.ts` reads the stack from
   * it). Over the top of a stack the gap has two sides, split by height from
   * the middle of the row above (the top of the first) to the middle of this one.
   */
  private dropTarget(clientY: number, ids: string[]): (DropGap & { row: HTMLElement | null }) | null {
    const rows = this.rows();
    if (!rows.length) return { above: null, side: null, row: null };
    const mid = (row: HTMLElement) => {
      const r = row.getBoundingClientRect();
      return (r.top + r.bottom) / 2;
    };
    if (clientY < rows[0].getBoundingClientRect().top) return { above: rows[0].dataset.id!, side: null, row: rows[0] };
    const index = rows.findIndex((row) => {
      const r = row.getBoundingClientRect();
      return clientY >= r.top && clientY < r.bottom;
    });
    const gap = index < 0 ? rows.length : clientY < mid(rows[index]) ? index : index + 1;
    const row = gap < rows.length ? rows[gap] : null;
    const anchor = row ? this.doc.layers.find((l) => l.id === row.dataset.id) : undefined;
    const target: DropGap & { row: HTMLElement | null } = { above: anchor?.id ?? null, side: null, row };
    if (!anchor) return target;
    const stack = stackUnder(this.doc.layers, anchor.id);
    const dragged = ids.map((id) => this.doc.layers.find((l) => l.id === id));
    // a folder, the stack's own base, or a layer of another folder does not join
    const joins = !!stack && dragged.length > 0 && dragged.every((l) => !!l && !l.isGroup && l.id !== stack.base && (l.parentId ?? '') === (anchor.parentId ?? ''));
    if (!stack || !joins) return target;
    if (stack.inside) return { ...target, side: 'join' };
    const top = gap > 0 ? mid(rows[gap - 1]) : rows[0].getBoundingClientRect().top;
    const band = Math.min(1, Math.max(0, Math.floor(((clientY - top) / Math.max(1, mid(rows[gap]) - top)) * 2)));
    return { ...target, side: band === 1 ? 'join' : 'above' };
  }

  private followDrag(e: DragEvent): void {
    const ids = this.dragging;
    if (!ids?.length) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = e.altKey ? 'copy' : 'move';
    this.dragPoint = { y: e.clientY, alt: e.altKey };
    this.startDragScroll();
    this.dragLineAt(e.clientY, e.altKey);
  }

  /** The drop line for a drag's pointer at `clientY` — from a `dragover`, or
   *  again after the list scrolled under a pointer that did not move. */
  private dragLineAt(clientY: number, alt: boolean): void {
    const ids = this.dragging;
    if (!ids?.length) return;
    const target = this.dropTarget(clientY, ids);
    if (!target) return this.hideDropLine();
    const rows = this.rows();
    if (!target.row && !rows.length) {
      // an empty list: the line lies in its top padding
      this.placeDropLine(4, 4, alt);
      return;
    }
    // the line sits in the 2px margin under the row above the gap, and starts
    // where a layer landing there would: in line with the row's own layers,
    // one clip's marker further in when it joins the stack
    const edge = target.row ?? rows[rows.length - 1];
    const indent = edge.offsetLeft + parseFloat(getComputedStyle(edge).paddingLeft) + (target.side === 'join' ? 14 : 0);
    this.placeDropLine(target.row ? target.row.offsetTop - 2 : edge.offsetTop + edge.offsetHeight, indent, alt);
  }

  /** While a drag is over the list, one frame at a time: the list scrolls by
   *  what the pointer's edge band asks (`edgeScrollDelta`) and the line is
   *  placed again. Until 2026-12-09 a drag past the visible end of a long
   *  list just stopped there. */
  private startDragScroll(): void {
    if (this.dragScrollFrame !== null) return;
    const tick = (): void => {
      this.dragScrollFrame = null;
      const point = this.dragPoint;
      if (!point || !this.dragging) return;
      const r = this.list.getBoundingClientRect();
      const delta = edgeScrollDelta(point.y, r.top, r.bottom, DRAG_EDGE, DRAG_SPEED);
      if (delta && this.list.scrollHeight > this.list.clientHeight) {
        this.list.scrollTop += delta;
        this.dragLineAt(point.y, point.alt);
      }
      this.dragScrollFrame = requestAnimationFrame(tick);
    };
    this.dragScrollFrame = requestAnimationFrame(tick);
  }

  private stopDragScroll(): void {
    if (this.dragScrollFrame !== null) cancelAnimationFrame(this.dragScrollFrame);
    this.dragScrollFrame = null;
    this.dragPoint = null;
  }

  private placeDropLine(top: number, indent: number, copy: boolean): void {
    this.dropLine.style.top = `${top}px`;
    this.dropLine.style.left = `${indent}px`;
    this.dropLine.style.width = `${Math.max(0, this.list.clientWidth - indent - 4)}px`;
    this.dropLine.classList.toggle('copy', copy);
    this.dropLine.hidden = false;
  }

  private hideDropLine(): void {
    this.dropLine.hidden = true;
  }

  private dropAt(e: DragEvent): void {
    const ids = this.dragging;
    this.dragging = null;
    this.hideDropLine();
    this.stopDragScroll();
    if (!ids?.length) return;
    e.preventDefault();
    const target = this.dropTarget(e.clientY, ids);
    if (!target) return;
    if (e.altKey) {
      this.onDuplicate(ids, { above: target.above, side: target.side });
      return;
    }
    const m = this.doc.manifest;
    if (!m) return;
    const before = this.doc.snapshot();
    dropLayers(m.layers, ids, target.above, target.side);
    if (this.doc.snapshot() !== before) this.doc.pushManifestHistory(before, '重排图层');
  }

  /** The eye under the pointer, if the swipe has reached another row: every
   *  row from the last one it set to this one takes the state, so a quick
   *  swipe leaves none out. */
  private swipeTo(e: PointerEvent): void {
    const swipe = this.swipe;
    const m = this.doc.manifest;
    if (!swipe || !m) return;
    const row = document.elementFromPoint(e.clientX, e.clientY)?.closest('.layer-row');
    if (!(row instanceof HTMLElement) || !this.list.contains(row)) return;
    const rows = this.rows();
    const index = rows.indexOf(row);
    if (index < 0 || index === swipe.last) return;
    let changed = false;
    for (const r of rows.slice(Math.min(swipe.last, index), Math.max(swipe.last, index) + 1)) {
      const layer = m.layers.find((l) => l.id === r.dataset.id);
      if (!layer || (layer.visible !== false) === swipe.visible) continue;
      layer.visible = swipe.visible;
      // the rule the single eye keeps: showing a layer shows what holds it
      if (swipe.visible) this.doc.revealChain(m, layer.id);
      changed = true;
    }
    swipe.last = index;
    if (changed) this.render();
  }

  /** The swipe's end: one undo step for everything it set, if it set anything. */
  private endSwipe(): void {
    const swipe = this.swipe;
    if (!swipe) return;
    this.swipe = null;
    if (this.doc.snapshot() !== swipe.before) this.doc.pushManifestHistory(swipe.before, '切换可见性');
  }

  private applyOpacity(): void {
    const layer = this.doc.activeLayer();
    if (!layer) return;
    layer.opacity = Number(this.opacityRange.value) / 100;
    this.opacityValue.textContent = `${this.opacityRange.value}%`;
    this.doc.recompose();
  }

  private applyFill(): void {
    const layer = this.doc.activeLayer();
    if (!layer) return;
    // compose applies the field only below 1 — dropping it at 100% keeps
    // manifests as clean as the PSD importer leaves them
    const v = Number(this.fillRange.value) / 100;
    if (v >= 1) delete layer.fillOpacity;
    else layer.fillOpacity = v;
    this.fillValue.textContent = `${this.fillRange.value}%`;
    this.doc.recompose();
  }

  private applyBlend(): void {
    const layer = this.doc.activeLayer();
    if (!layer) return;
    layer.blendMode = this.blendSelect.value as typeof layer.blendMode;
    this.doc.recompose();
  }

  render(): void {
    // a rebuild would orphan the open rename editor — commit it first so
    // the user's typing lands instead of vanishing
    this.commitRename();
    const active = this.doc.activeLayer();
    this.list.replaceChildren();
    this.updateThumb();
    this.thumbsPending = false;

    // collapsed groups hide their whole subtree (session state, ✗40)
    const skip = new Set<string>();
    const subtreeOf = (gid: string): void => {
      for (const l of this.doc.layers) {
        if (l.parentId === gid) {
          skip.add(l.id);
          subtreeOf(l.id);
        }
      }
    };
    for (const g of this.doc.layers) {
      if (g.isGroup && this.collapsedGroups.has(g.id)) subtreeOf(g.id);
    }

    // top-first: walk the bottom-to-top array backwards
    for (let i = this.doc.layers.length - 1; i >= 0; i--) {
      const layer = this.doc.layers[i];
      if (skip.has(layer.id)) continue;
      const row = document.createElement('div');
      row.className = 'layer-row' + (layer.isGroup ? ' group-row' : '');
      if (layer.parentId) row.style.paddingLeft = '18px';
      if (layer.id === this.doc.activeLayerId || this.doc.selectedIds.has(layer.id)) row.classList.add('selected');
      if (layer.visible === false) row.classList.add('hidden-layer');
      row.dataset.id = layer.id;
      row.draggable = true;

      const eye = document.createElement('span');
      eye.className = 'layer-eye' + (layer.visible === false ? ' off' : '');
      // PS leaves an empty, column-aligned slot for hidden layers — the
      // tiny "·" was nearly invisible (audit ✗46)
      eye.textContent = layer.visible === false ? '▢' : '👁';
      eye.title = '显示/隐藏 · 按住拖动可连续切换 · Alt+点击独奏';
      // Photoshop's eye swipe: pressing an eye shows or hides its layer, and
      // keeping the button down while moving along the list gives every eye
      // passed the same state — one undo step (endSwipe). With layers
      // selected, their eye works on all of them.
      eye.addEventListener('pointerdown', (e) => {
        if (e.button !== 0 || e.altKey) return;
        e.preventDefault();
        e.stopPropagation();
        // a rename open elsewhere commits first: the swipe's step starts after it
        this.commitRename();
        const m = this.doc.manifest;
        if (!m) return;
        const before = this.doc.snapshot();
        const targets = this.doc.selectedIds.has(layer.id) ? this.workedIds() : [layer.id];
        const visible = layer.visible === false;
        for (const id of targets) {
          const target = m.layers.find((l) => l.id === id);
          if (!target) continue;
          target.visible = visible;
          // anchored-PSD linkage: the composite anchor covers the editable
          // stack, so revealing any of the stack must dismiss it — one click.
          // The reverse direction is deliberately NOT automatic: force-
          // restoring the anchor when the group hides fought artists who had
          // hidden it on purpose (they toggle it back with its own eye).
          // revealChain (shared with paint targeting) lights the ancestors
          // and drops the anchor.
          if (visible) this.doc.revealChain(m, target.id);
        }
        this.swipe = { visible, before, last: this.rows().indexOf(row) };
        this.render();
      });
      eye.addEventListener('click', (e) => {
        e.stopPropagation();
        // a plain press was the swipe's first step (pointerdown)
        if (!e.altKey) return;
        // PS: Alt+click an eye = solo that layer; clicking the soloed eye
        // again (Alt still held) shows everything
        const wasSolo = this.doc.layers.every((l) => (l.id === layer.id ? l.visible !== false : l.visible === false));
        this.doc.withUndo(wasSolo ? '取消独奏' : '独奏图层', (m) => {
          for (const l of m.layers) l.visible = wasSolo ? true : l.id === layer.id;
        });
      });
      row.append(eye);

      // PS marks a clipped layer with a bent arrow, one step in: what it is
      // clipped to, by name
      if (typeof layer.clipTo === 'string') {
        const clip = document.createElement('span');
        clip.className = 'layer-clip';
        clip.textContent = '↖';
        const base = this.doc.layers.find((l) => l.id === layer.clipTo);
        clip.title = `剪贴到 ${base?.name ?? base?.id ?? layer.clipTo}`;
        row.append(clip);
      }

      const thumb = document.createElement('div');
      thumb.className = 'layer-thumb';
      if (layer.kind === 'image' && layer.imageFile) {
        // lazy assets: the full-res bitmap may not be decoded (that is the
        // point), so fall back to the panel's own thumbnail-size decodes
        const img = this.doc.assets.get(layer.imageFile) ?? this.doc.thumbFor(layer.imageFile) ?? undefined;
        if (img) {
          const cv = document.createElement('canvas');
          cv.width = 34;
          cv.height = 34;
          const cx = cv.getContext('2d')!;
          const scale = Math.min(34 / img.width, 34 / img.height);
          const w = img.width * scale, h = img.height * scale;
          cx.drawImage(img as CanvasImageSource, (34 - w) / 2, (34 - h) / 2, w, h);
          thumb.append(cv);
        } else {
          this.doc.warmThumb(layer.imageFile);
          this.thumbsPending = true;
        }
      } else if (layer.kind === 'solid') {
        // a solid is a number — the swatch is the layer, no asset to decode
        const cv = document.createElement('canvas');
        cv.width = 34;
        cv.height = 34;
        const [r, g, b] = layer.solid?.color ?? [0, 0, 0];
        cv.getContext('2d')!.fillStyle = `rgb(${Math.round(r)},${Math.round(g)},${Math.round(b)})`;
        cv.getContext('2d')!.fillRect(0, 0, 34, 34);
        thumb.append(cv);
      } else {
        // groups get the folder face (✗40); adjustments keep ◐
        thumb.textContent = layer.isGroup ? (this.collapsedGroups.has(layer.id) ? '📁' : '📂') : '◐';
        thumb.style.display = 'grid';
        thumb.style.placeItems = 'center';
        thumb.style.color = '#bbb';
      }
      // group collapse triangle (✗40): ▸ collapsed / ▾ open
      if (layer.isGroup) {
        const toggle = document.createElement('span');
        toggle.className = 'grp-toggle';
        toggle.textContent = this.collapsedGroups.has(layer.id) ? '▸' : '▾';
        toggle.title = '折叠/展开组';
        toggle.addEventListener('click', (e) => {
          e.stopPropagation();
          if (this.collapsedGroups.has(layer.id)) this.collapsedGroups.delete(layer.id);
          else this.collapsedGroups.add(layer.id);
          this.render();
        });
        row.prepend(toggle);
      }
      // layer lock (roadmap UI #3, format v8): blocks paint/move/transform/
      // nudge/delete in the editor; visibility and stacking stay free. The
      // agent's ops refuse a locked layer the same way, unless the op says
      // force — and so does a layer that is (or may be) the owner's work
      // (madeBy / touchedBy: whole rewrites need force, painting onto it does not)
      const lock = document.createElement('button');
      lock.className = 'layer-lock' + (layer.locked ? ' on' : '');
      lock.textContent = layer.locked ? '🔒' : '🔓';
      lock.title = layer.locked ? '解锁图层（当前拒绝绘制/移动/变换/删除；agent 的 op 同样被拒绝，除非它明确 force）' : '锁定图层（防止误编辑——人和 agent 都改不动）';
      lock.addEventListener('click', (e) => {
        e.stopPropagation();
        this.doc.withUndo(layer.locked ? '解锁图层' : '锁定图层', (m) => {
          const l = m.layers.find((x) => x.id === layer.id);
          if (!l) return;
          if (l.locked) delete l.locked;
          else {
            l.locked = true;
            if (m.version < 8) m.version = 8;
          }
        });
        this.render();
      });
      row.append(lock);
      // provenance: whose layer this is. The owner's (made here, or painted
      // on here) and the unrecorded (every layer older than the record — the
      // agent's ops treat it as possibly the owner's) are what the agent must
      // not rewrite whole; α is the agent's own.
      const who = layer.madeBy === 'owner' || layer.touchedBy?.includes('owner')
        ? ['👤', 'owner 的图层（在这里创建或在上面画过）：agent 的 op 要整层改写它，必须明确 force', '.85']
        : layer.madeBy === 'agent' ? ['α', 'agent 创建的图层，owner 没有在上面画过', '.85']
        : ['·', '来源未记录（早于来源记录、手工或导入的图层）：agent 的 op 按「可能是 owner 的作品」对待', '.5'];
      const badge = document.createElement('span');
      badge.className = 'layer-who';
      badge.textContent = who[0];
      badge.title = who[1];
      badge.style.cssText = `font-size:10px;line-height:1;opacity:${who[2]};width:12px;text-align:center;`;
      row.append(badge);
      // 锁定透明像素 (T14, PS transparency lock): painting lands only on
      // already-opaque pixels — additive layer flag, render-identical
      const la = document.createElement('button');
      la.className = 'layer-lock' + (layer.lockAlpha ? ' on' : '');
      la.textContent = '▦';
      la.title = layer.lockAlpha ? '解除锁定透明像素' : '锁定透明像素（着墨只落在已不透明像素上）';
      la.addEventListener('click', (e) => {
        e.stopPropagation();
        this.doc.withUndo(layer.lockAlpha ? '解除锁定透明像素' : '锁定透明像素', (m) => {
          const l = m.layers.find((x) => x.id === layer.id);
          if (!l) return;
          if (l.lockAlpha) delete l.lockAlpha;
          else l.lockAlpha = true;
        });
        this.render();
      });
      row.append(la);
      row.append(thumb);
      if (layer.locked) row.classList.add('locked');

      // PS layer-mask strip (roadmap UI #1): the mask thumbnail rides beside
      // the layer thumb with a chain toggle — 🔗 the mask follows the layer
      // transform; unlinked it keeps its own document-space maskPlacement
      if (layer.mask) {
        const unlinked = layer.mask.maskLinked === false;
        const chain = document.createElement('button');
        chain.className = 'mask-chain';
        chain.textContent = unlinked ? '⛓' : '🔗';
        chain.title = unlinked
          ? '蒙版已解链（独立摆放）——点击重新链接，跟随图层变换'
          : '点击解链蒙版：不再跟随图层变换，可用移动工具单独摆放（蒙版目标态）';
        chain.addEventListener('click', (e) => {
          e.stopPropagation();
          this.doc.withUndo(unlinked ? '链接蒙版' : '解链蒙版', (m) => {
            const l = m.layers.find((x) => x.id === layer.id);
            const mk = l?.mask;
            if (!mk) return;
            if (mk.maskLinked === false) {
              delete mk.maskLinked;
              delete mk.maskPlacement;
            } else {
              // freeze the mask where it renders today: the layer's transform
              // box (a transformless layer = the canvas rect, which is what
              // setMask's fills synthesize)
              const t = l?.transform;
              mk.maskLinked = false;
              mk.maskPlacement = t && t.width && t.height
                ? { x: t.x ?? 0, y: t.y ?? 0, width: t.width, height: t.height }
                : { x: 0, y: 0, width: m.canvas.width, height: m.canvas.height };
              if (m.version < 3) m.version = 3; // v2 readers would stretch it back
            }
          });
          this.render();
        });
        row.append(chain);
        const mthumb = document.createElement('div');
        mthumb.className = 'layer-thumb mask-thumb';
        mthumb.title = '图层蒙版——点击进入蒙版绘制目标';
        mthumb.addEventListener('click', (e) => {
          e.stopPropagation();
          // PS: clicking the mask thumbnail makes the mask the paint target
          if (!this.actions.isMaskTarget()) this.actions.toggleMaskTarget();
        });
        const mimg = this.doc.assets.get(layer.mask.file) ?? this.doc.thumbFor(layer.mask.file) ?? undefined;
        if (mimg) {
          const cv = document.createElement('canvas');
          cv.width = 26;
          cv.height = 26;
          const cx = cv.getContext('2d')!;
          const s = Math.min(26 / mimg.width, 26 / mimg.height);
          const w = mimg.width * s, h = mimg.height * s;
          cx.drawImage(mimg as CanvasImageSource, (26 - w) / 2, (26 - h) / 2, w, h);
          mthumb.append(cv);
        } else {
          this.doc.warmThumb(layer.mask.file);
          this.thumbsPending = true;
        }
        row.append(mthumb);
      }

      const name = document.createElement('span');
      name.className = 'layer-name';
      name.textContent = layer.name ?? layer.id;
      name.title = '双击重命名';
      // PS: double-click the NAME = rename (every kind); double-click the
      // THUMBNAIL = open that layer's editor (✗37 — the two used to share
      // one handler and renaming silently didn't exist for text/shape/adj)
      name.addEventListener('dblclick', (e) => {
        e.stopPropagation();
        this.startRename(name, layer.id);
      });
      row.append(name);

      thumb.title = layer.kind === 'adjustment' ? '双击打开调整面板 · Ctrl+点击载入选区'
        : layer.kind === 'solid' ? '双击改颜色 · Ctrl+点击载入选区'
        : layer.text ? '双击编辑文字 · Ctrl+点击载入选区'
        : layer.shape ? '双击编辑形状 · Ctrl+点击载入选区'
        : 'Ctrl+点击载入选区';
      thumb.addEventListener('dblclick', (e) => {
        e.stopPropagation();
        if (layer.kind === 'adjustment') this.actions.openAdjustment(layer.id);
        else if (layer.kind === 'solid') this.actions.openSolidEditor(layer.id);
        else if (layer.text) this.actions.openTextEditor(layer.id);
        else if (layer.shape) this.actions.openShapeEditor(layer.id);
      });
      // PS: Ctrl+click a thumbnail = its pixels become the selection (✗51)
      thumb.addEventListener('click', (e) => {
        if (!(e.ctrlKey || e.metaKey)) return;
        e.stopPropagation();
        this.actions.selectionFromLayer(layer.id);
      });

      row.addEventListener('click', (e) => {
        const doc = this.doc;
        // PS: Alt+click between two layers toggles the clipping mask — here
        // Alt+click on a row toggles its clip to the layer below
        if (e.altKey && !e.ctrlKey && !e.shiftKey) {
          e.preventDefault();
          e.stopPropagation();
          doc.activeLayerId = layer.id;
          this.actions.toggleClip();
          return;
        }
        if (e.ctrlKey || e.metaKey) {
          // PS Ctrl-click: toggle membership; the active layer is already
          // "selected" conceptually, so it joins the set before toggling
          if (!doc.selectedIds.size && doc.activeLayerId) doc.selectedIds.add(doc.activeLayerId);
          if (doc.selectedIds.has(layer.id)) doc.selectedIds.delete(layer.id);
          else doc.selectedIds.add(layer.id);
          doc.activeLayerId = layer.id;
        } else if (e.shiftKey && doc.activeLayerId) {
          if (!doc.selectedIds.size) doc.selectedIds.add(doc.activeLayerId);
          // PS Shift-click: range over the panel's visual (top-first) order
          const rows = [...this.list.children] as Array<HTMLElement>;
          const ids = rows.map((r) => r.dataset.id!);
          const a = ids.indexOf(doc.activeLayerId);
          const b = ids.indexOf(layer.id);
          if (a >= 0 && b >= 0) {
            for (const id of ids.slice(Math.min(a, b), Math.max(a, b) + 1)) doc.selectedIds.add(id);
          }
          doc.activeLayerId = layer.id;
        } else {
          doc.selectedIds.clear();
          doc.activeLayerId = layer.id;
        }
        doc.notify();
      });

      row.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        e.stopPropagation();
        // Photoshop: the menu on a selected row is the selection's; on any
        // other row it selects that one
        if (!this.doc.selectedIds.has(layer.id)) this.doc.selectedIds.clear();
        this.doc.activeLayerId = layer.id;
        this.doc.notify();
        const targets = this.doc.selectedIds.size > 1 ? [...this.doc.selectedIds] : [layer.id];
        const selected = targets
          .map((id) => this.doc.layers.find((l) => l.id === id))
          .filter((l): l is NonNullable<typeof l> => !!l);
        const allHidden = selected.every((l) => l.visible === false);
        const plainImage = layer.kind === 'image' && !layer.isGroup;
        // a solid carries pixels too: effects and duplicate answer for it
        const pixels = (layer.kind === 'image' || layer.kind === 'solid') && !layer.isGroup;
        // the plan doc.mergeDown runs — a solid merges down like an image layer
        const mergeable = planMergeDown(this.doc.layers, layer.id).ok;
        // per-kind editors + disabled states (audit ✗8/✗72): the menu reads
        // as if PS wrote it — what can't run is grayed, not silent
        const editors: Array<{ label: string; run: () => void }> = [];
        if (layer.text) editors.push({ label: '编辑文字', run: () => this.actions.openTextEditor(layer.id) });
        if (layer.shape) editors.push({ label: '编辑形状', run: () => this.actions.openShapeEditor(layer.id) });
        if (layer.adjustment) editors.push({ label: '调整面板…', run: () => this.actions.openAdjustment(layer.id) });
        if (layer.kind === 'solid') editors.push({ label: '纯色颜色…', run: () => this.actions.openSolidEditor(layer.id) });
        if (layer.recipe) editors.push({ label: '配方…', run: () => this.actions.openRecipe(layer.id) });
        if (pixels) editors.push({ label: '图层效果…', run: () => this.actions.openEffects() });
        if (plainImage) editors.push({
          label: '清理蒙版（修边）',
          run: () => {
            void import('./clean-matte.js').then((m) => m.applyCleanMatte(this.doc, layer.id));
          },
        });
        if (plainImage) editors.push({
          label: '亮度蒙版',
          run: () => {
            void import('./luminosity-mask.js').then((m) => m.applyLuminosityMask(this.doc, layer.id));
          },
        });
        showContextMenu(e.clientX, e.clientY, [
          {
            // the whole selection, as one step: all hidden, shown; anything else, hidden
            label: allHidden ? '显示图层' : '隐藏图层',
            run: () => {
              this.doc.withUndo('切换可见性', (m) => {
                for (const id of targets) {
                  const target = m.layers.find((l) => l.id === id);
                  if (!target) continue;
                  target.visible = allHidden;
                  if (target.visible !== false) this.doc.revealChain(m, target.id);
                }
              });
            },
          },
          { label: '复制图层', hint: 'Ctrl+J', run: () => this.onDuplicate(targets), disabled: !selected.length || selected.some((l) => l.isGroup) },
          { label: '删除图层', danger: true, run: () => this.onDelete(targets) },
          // the panel re-renders on this menu's own notify — the row captured
          // above may already be detached, so re-query it at click time or
          // the rename input lands in a detached node (invisible)
          { label: '重命名', run: () => {
            const live = document.querySelector(`#layer-list .layer-row[data-id="${layer.id}"]`);
            this.startRename((live ?? row).querySelector('.layer-name') as HTMLElement, layer.id);
          } },
          ...(editors.length ? [{ label: '', sep: true } as MenuItem] : []),
          ...editors,
          { label: '', sep: true },
          { label: layer.clipTo ? '释放剪贴蒙版' : '剪贴到下层', run: () => this.actions.toggleClip(), disabled: !!layer.isGroup },
          { label: '成组', hint: 'Ctrl+G', run: () => this.actions.groupLayers(), disabled: !!layer.parentId },
          { label: '解组', run: () => this.actions.ungroupLayer(), disabled: !(layer.isGroup || layer.parentId) },
          { label: '合并向下', hint: 'Ctrl+E', run: () => this.actions.mergeDown(), disabled: !mergeable },
        ]);
      });

      row.addEventListener('dragstart', (e) => {
        // a press on an eye is a swipe, not a drag of the row
        if (this.swipe) {
          e.preventDefault();
          return;
        }
        // a row among the selected ones drags them all; the list follows
        // (followDrag) and names the gap they land in
        const ids = this.doc.selectedIds.has(layer.id) ? this.workedIds() : [layer.id];
        this.dragging = ids;
        if (e.dataTransfer) {
          e.dataTransfer.setData('text/plain', ids.join('\n'));
          e.dataTransfer.effectAllowed = 'copyMove';
        }
      });

      this.list.append(row);
    }
    // the drop line outlives the rows: every rebuild puts it back
    this.list.append(this.dropLine);

    // reveal the active row (PS: selecting on canvas scrolls the panel —
    // audit ✗69); only when it's actually out of view
    const activeRow = this.list.querySelector(`.layer-row[data-id="${this.doc.activeLayerId ?? ''}"]`);
    if (activeRow instanceof HTMLElement) {
      const r = activeRow.getBoundingClientRect();
      const host = this.list.getBoundingClientRect();
      if (r.bottom > host.bottom || r.top < host.top) activeRow.scrollIntoView({ block: 'nearest' });
    }

    const maskBtn = document.getElementById('btn-mask-paint')!;
    maskBtn.classList.toggle('active', this.actions.isMaskTarget());
    this.opacityRange.value = String(Math.round((active?.opacity ?? 1) * 100));
    this.opacityValue.textContent = `${this.opacityRange.value}%`;
    // PS: only pixel-carrying layers have a Fill value — adjustments/groups
    // scale through plain opacity (a solid carries pixels too)
    this.fillRange.disabled = active?.kind !== 'image' && active?.kind !== 'solid';
    this.fillRange.value = String(Math.round((active?.fillOpacity ?? 1) * 100));
    this.fillValue.textContent = `${this.fillRange.value}%`;
    this.blendSelect.value = active?.blendMode ?? 'normal';
    // thumbnail decodes queued during this rebuild land asynchronously —
    // refresh (debounced) while decodes are actually in flight; permanently
    // missing thumbnails must not spin this loop forever
    if (this.thumbsPending && this.doc.thumbsInFlight() && this.thumbRefreshTimer === null) {
      this.thumbRefreshTimer = window.setTimeout(() => {
        this.thumbRefreshTimer = null;
        if (this.thumbsPending && this.doc.thumbsInFlight()) this.render();
      }, 900);
    }
  }

  /** Canvas thumbnail in the panel head: the live composite, contain-fit. */
  private updateThumb(): void {
    const thumb = document.getElementById('canvas-thumb') as HTMLCanvasElement | null;
    const comp = this.doc.composite;
    if (!thumb || !comp) return;
    const ctx = thumb.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, thumb.width, thumb.height);
    const scale = Math.min(thumb.width / comp.width, thumb.height / comp.height);
    const w = comp.width * scale;
    const h = comp.height * scale;
    ctx.imageSmoothingQuality = 'low';
    ctx.drawImage(comp, (thumb.width - w) / 2, (thumb.height - h) / 2, w, h);
  }

  private startRename(name: HTMLElement, id: string): void {
    const layer = this.doc.layers.find((l) => l.id === id);
    if (!layer) return;
    // a re-render (any doc change) must not silently destroy an open editor:
    // commit the pending value first — this also makes the blur commit the
    // single commit path
    this.commitRename();
    const input = document.createElement('input');
    input.value = layer.name ?? layer.id;
    name.replaceChildren(input);
    input.focus();
    input.select();
    this.openRename = { input, id };
    input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') input.blur();
      if (e.key === 'Escape') {
        input.value = layer.name ?? layer.id;
        input.blur();
      }
    });
    input.addEventListener('blur', () => this.commitRename(), { once: true });
  }

  /** Commits the open rename editor, if any (blur and pre-render hook). */
  private commitRename(): void {
    const open = this.openRename;
    if (!open) return;
    this.openRename = null;
    const layer = this.doc.layers.find((l) => l.id === open.id);
    const value = open.input.value.trim();
    if (layer && value && value !== layer.name) {
      this.doc.withUndo('重命名图层', (m) => {
        m.layers.find((l) => l.id === open.id)!.name = value;
      });
    } else {
      this.doc.notify();
    }
  }

  private openRename: { input: HTMLInputElement; id: string } | null = null;
}
