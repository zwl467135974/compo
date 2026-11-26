/**
 * Merge Down (PS ⌘E / the editor's 图层 › 合并向下): the plan, the layers to
 * composite, the record that replaces the pair and the references that
 * followed it — the pure half of `DocumentModel.mergeDown`. The editor
 * composites `mergeDownSubset` and hands the pixels to `applyMergeDown`; the
 * same functions run under node in test/merge-down.test.ts.
 *
 * The semantics are PhotoCraft's `pixels::merge_down` and Compositor's
 * `mergeLayers`: the pair is composited on its own — blend modes, opacity,
 * masks, effects and the clipping between the two baked in — and the result
 * replaces the lower layer. It keeps the lower layer's name, blend mode and
 * place in the document (its group, its own clip base and live mask), and
 * everything that referenced either layer references the result. Photoshop
 * keeps the lower layer's mode too. The editor used to build the result as a
 * bare root-level image layer, which turned a multiply shading layer into a
 * plain colour wash the moment anything was merged into it, left `clipTo` /
 * `maskSourceId` pointing at a removed layer (a document the loader rejects),
 * and pulled the pair out of its groups before compositing — where the walk
 * never visits a child whose group is absent, so two layers merged inside a
 * group became one empty layer.
 *
 * What a merge on its own cannot keep (Photoshop merges the pair on its own
 * too, and changes the same way): a blend mode has nothing to blend with
 * where the lower layer is transparent, so the upper layer shows as plain
 * colour there; whatever is merged into a clipped or blended lower layer
 * takes that clip and that mode from then on. One thing is compo's own: a
 * group's opacity scales each child on its own, so inside a group at less
 * than full opacity the merged layer differs wherever the upper layer does
 * not simply cover — one layer cannot stand for two scaled ones (measured
 * at 16/255 for a multiply tint in a 60% group). And hidden layers are
 * skipped by the compositor, so by the merge.
 */
import { hasPixels } from './compose.js';
import type { Layer, Manifest } from './types.js';

export type MergeDownPlan = { ok: true; below: Layer; active: Layer } | { ok: false; why: string };

const label = (l: Layer): string => l.name || '未命名图层';

/** The pair Merge Down would merge. `why` is the sentence the status bar
 *  shows; empty where the grayed menu item already says it (nothing that
 *  carries pixels is active, or nothing is below it). */
export function planMergeDown(layers: Layer[], activeId: string | null | undefined): MergeDownPlan {
  const active = layers.find((l) => l.id === activeId);
  if (!active || active.isGroup || !hasPixels(active)) return { ok: false, why: '' };
  const idx = layers.indexOf(active);
  const below = idx >= 1 ? layers[idx - 1] : undefined;
  if (!below) return { ok: false, why: '' };
  if (below.isGroup || !hasPixels(below)) {
    // a silent refusal reads as a broken shortcut — say why nothing happened
    return { ok: false, why: `无法向下合并：“${label(below)}”不是普通图像图层` };
  }
  // the layer below in the same folder: in the flat list the first child of a
  // group has the group itself below it, and a layer above a group its last child
  if ((below.parentId ?? null) !== (active.parentId ?? null)) {
    return { ok: false, why: `无法向下合并：“${label(active)}”和“${label(below)}”不在同一组` };
  }
  // the lock promises paint, move, transform and delete are refused — a merge deletes
  for (const l of [active, below]) {
    if (l.locked) return { ok: false, why: `无法向下合并：“${label(l)}”已锁定` };
  }
  return { ok: true, below, active };
}

/** The layers to composite for the pair, in flat-list order:
 *  - the groups the pair sits in, as pass-through stand-ins at full opacity
 *    with their masks left out. The compositor reaches a child only through
 *    its group, so the stand-ins are what get the pair rendered at all; the
 *    result stays inside those groups and takes their opacity and masks
 *    there, once — baking either here would apply it twice.
 *  - the pair itself (a copy of the upper layer when its gates are re-addressed).
 *  - a HIDDEN stand-in for every layer outside the pair that gates the upper
 *    layer — a clip base other than the lower layer, a live-mask source, and
 *    whatever gates those. A gate whose source is not in the rendered document
 *    is not applied (compose reads a missing source as nothing to gate by), so
 *    without the stand-ins the merged layer would carry the upper layer
 *    ungated; a hidden layer still gates and never draws. The stand-ins go by
 *    private ids and only the upper layer looks them up: the lower layer's own
 *    gates find no source in the composite and are not applied there — they
 *    stay on the result as live references and act once, in the document. */
export function mergeDownSubset(layers: Layer[], below: Layer, active: Layer): Layer[] {
  const byId = new Map(layers.map((l) => [l.id, l] as const));
  const ancestors: Layer[] = [];
  for (let pid = below.parentId, hops = 0; pid && hops < 64; hops++, pid = byId.get(pid)?.parentId) {
    const group = byId.get(pid);
    if (!group || group.isGroup !== true) break;
    const passThrough: Layer = { ...group, opacity: 1 };
    delete passThrough.mask;
    passThrough.visible = true;
    ancestors.unshift(passThrough);
  }
  const standIns: Layer[] = [];
  const alias = new Map<string, string>();
  const used = new Set<string>();
  const privateId = (id: string): string => {
    let candidate = `merge-gate:${id}`;
    for (let n = 2; byId.has(candidate) || used.has(candidate); n++) candidate = `merge-gate:${id}#${n}`;
    used.add(candidate);
    return candidate;
  };
  /** the stand-in that stands in for `id` in this composite, or undefined when
   *  the document has no such gate to stand in for */
  const standInFor = (id: string): string | undefined => {
    if (id === below.id) return id; // the lower layer is in the composite itself
    const known = alias.get(id);
    if (known) return known;
    const source = byId.get(id);
    if (!source) return undefined;
    const standIn: Layer = { ...source, id: privateId(id), visible: false };
    delete standIn.parentId;
    alias.set(id, standIn.id); // before the walk: a cycle ends here
    standIns.push(standIn);
    const clip = source.clipTo ? standInFor(source.clipTo) : undefined;
    const live = source.maskSourceId ? standInFor(source.maskSourceId) : undefined;
    if (clip) standIn.clipTo = clip; else delete standIn.clipTo;
    if (live) standIn.maskSourceId = live; else delete standIn.maskSourceId;
    return standIn.id;
  };
  const upper: Layer = { ...active };
  const clip = active.clipTo ? standInFor(active.clipTo) : undefined;
  const live = active.maskSourceId ? standInFor(active.maskSourceId) : undefined;
  if (!clip) delete upper.clipTo; else upper.clipTo = clip;
  if (!live) delete upper.maskSourceId; else upper.maskSourceId = live;
  return [...ancestors, below, upper, ...standIns];
}

/** The record that replaces the pair, given the composite as a full-canvas
 *  image. Built from an allow-list: the composite already carries opacity,
 *  fill opacity, masks, effects, Blend If and both layers' pixels, and
 *  nothing that described how the OLD pixels were made (text, shape, stroke
 *  records, a recipe, a parse) describes these. */
export function mergedMergeDownLayer(
  below: Layer,
  active: Layer,
  pixels: { id: string; imageFile: string },
  canvas: { width: number; height: number },
): Layer {
  const merged: Layer = {
    id: pixels.id,
    name: below.name,
    kind: 'image',
    imageFile: pixels.imageFile,
    transform: { x: 0, y: 0, width: canvas.width, height: canvas.height },
  };
  // the result takes the lower layer's place: its group, its own clip base
  // and live mask (unless that was the upper layer — merged away, so baked)
  if (below.parentId !== undefined) merged.parentId = below.parentId;
  if (below.clipTo !== undefined && below.clipTo !== active.id) merged.clipTo = below.clipTo;
  if (below.maskSourceId !== undefined && below.maskSourceId !== active.id) merged.maskSourceId = below.maskSourceId;
  // Photoshop keeps the lower layer's mode; its opacity is in the pixels
  if (below.blendMode !== undefined) merged.blendMode = below.blendMode;
  if (below.lockAlpha) merged.lockAlpha = true;
  // a pair that was hidden stays hidden
  if (below.visible === false && active.visible === false) merged.visible = false;
  return merged;
}

/** The manifest edit: the pair, still neighbours, replaced at the lower
 *  layer's slot; a layer clipped to either, or fed by either as a live mask,
 *  now follows the result. Returns the new layer, or null when the stack
 *  moved under the merge — nothing is changed then. */
export function applyMergeDown(
  m: Manifest,
  belowId: string,
  activeId: string,
  pixels: { id: string; imageFile: string },
): Layer | null {
  const layers = m.layers;
  const i = layers.findIndex((l) => l.id === belowId);
  if (i < 0 || layers[i + 1]?.id !== activeId) return null;
  const below = layers[i];
  const active = layers[i + 1];
  const merged = mergedMergeDownLayer(below, active, pixels, m.canvas);
  for (const l of layers) {
    if (l === below || l === active) continue;
    if (l.clipTo === belowId || l.clipTo === activeId) l.clipTo = merged.id;
    if (l.maskSourceId === belowId || l.maskSourceId === activeId) l.maskSourceId = merged.id;
  }
  layers.splice(i, 2, merged);
  return merged;
}
