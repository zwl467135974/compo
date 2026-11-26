/**
 * Layers panel — PS layout: topmost layer first (manifest stores bottom-to-top
 * and the panel renders reversed). Selection, visibility, rename, drag
 * reorder, opacity/blend for the active layer.
 */
import { BLEND_MODES } from '../../src/types.js';
import { planMergeDown } from '../../src/merge-down.js';
import { showContextMenu, type MenuItem } from './context-menu.js';
import type { DocumentModel } from './document.js';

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

  constructor(
    private readonly doc: DocumentModel,
    private readonly onDuplicate: (id: string) => void,
    private readonly onDelete: (id: string) => void,
    private readonly actions: PanelActions,
  ) {
    this.list = document.getElementById('layer-list')!;
    this.opacityRange = document.getElementById('opacity-range') as HTMLInputElement;
    this.opacityValue = document.getElementById('opacity-value')!;
    this.fillRange = document.getElementById('fill-range') as HTMLInputElement;
    this.fillValue = document.getElementById('fill-value')!;
    this.blendSelect = document.getElementById('blend-select') as HTMLSelectElement;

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

    document.getElementById('btn-duplicate')!.addEventListener('click', () => {
      if (this.doc.activeLayerId) onDuplicate(this.doc.activeLayerId);
    });
    document.getElementById('btn-delete')!.addEventListener('click', () => {
      if (this.doc.activeLayerId) onDelete(this.doc.activeLayerId);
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
      eye.title = '显示/隐藏 · Alt+点击独奏';
      eye.addEventListener('click', (e) => {
        e.stopPropagation();
        // PS: Alt+click an eye = solo that layer; clicking the soloed eye
        // again (Alt still held) shows everything
        if (e.altKey) {
          const wasSolo = this.doc.layers.every((l) => (l.id === layer.id ? l.visible !== false : l.visible === false));
          this.doc.withUndo(wasSolo ? '取消独奏' : '独奏图层', (m) => {
            for (const l of m.layers) l.visible = wasSolo ? true : l.id === layer.id;
          });
          return;
        }
        this.doc.withUndo('切换可见性', (m) => {
          const target = m.layers.find((l) => l.id === layer.id)!;
          target.visible = target.visible === false;
          // anchored-PSD linkage: the composite anchor covers the editable
          // stack, so revealing any of the stack must dismiss it — one click.
          // The reverse direction is deliberately NOT automatic: force-
          // restoring the anchor when the group hides fought artists who had
          // hidden it on purpose (they toggle it back with its own eye).
          // revealChain (shared with paint targeting) lights the ancestors
          // and drops the anchor.
          if (target.visible !== false) this.doc.revealChain(m, target.id);
        });
      });
      row.append(eye);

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
        this.doc.activeLayerId = layer.id;
        this.doc.selectedIds.clear();
        this.doc.notify();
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
            label: layer.visible === false ? '显示图层' : '隐藏图层',
            run: () => {
              this.doc.withUndo('切换可见性', (m) => {
                const target = m.layers.find((l) => l.id === layer.id)!;
                target.visible = target.visible === false;
                if (target.visible !== false) this.doc.revealChain(m, target.id);
              });
            },
          },
          { label: '复制图层', hint: 'Ctrl+J', run: () => this.onDuplicate(layer.id), disabled: !pixels },
          { label: '删除图层', danger: true, run: () => this.onDelete(layer.id) },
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
        e.dataTransfer?.setData('text/plain', layer.id);
      });
      row.addEventListener('dragover', (e) => {
        e.preventDefault();
        row.classList.add('drag-over');
      });
      row.addEventListener('dragleave', () => row.classList.remove('drag-over'));
      row.addEventListener('drop', (e) => {
        e.preventDefault();
        row.classList.remove('drag-over');
        const draggedId = e.dataTransfer?.getData('text/plain');
        if (!draggedId || draggedId === layer.id) return;
        // dropping ON a row places the dragged layer right above it (panel order)
        this.doc.withUndo('重排图层', (m) => {
          const from = m.layers.findIndex((l) => l.id === draggedId);
          if (from < 0) return;
          const [moved] = m.layers.splice(from, 1);
          let to = m.layers.findIndex((l) => l.id === layer.id);
          // panel shows reversed: "above layer" in panel = one closer to its top = higher index +1? panel-above = later in array
          to = to + 1; // insert after the drop target (visually above it in the reversed list)
          m.layers.splice(to, 0, moved);
        });
      });

      this.list.append(row);
    }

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
