/**
 * The clipping-stack rule, shared by the op channel (both engines —
 * engine-rs/src/apply.rs carries the mirror) and the editor's Layers panel.
 *
 * A clip holds by id wherever a layer sits, but a clipped layer only reads
 * as clipped — in the panel, and in Photoshop — while it sits in the run of
 * layers directly above its base. So a layer taken or moved settles what
 * that did: a clip whose base is gone, or that held before and no longer
 * does, is released, and a layer dropped inside a stack joins it. A clip
 * that was already off its base before is not this change's to touch.
 * Nothing here renders.
 */
import type { Layer } from './types.js';

/** The layers of each parent in stack order (bottom first). A stack is read
 *  among siblings, so a layer inside a folder is not held by one outside it. */
function stacksOf(layers: Layer[]): Layer[][] {
  const byParent = new Map<string, Layer[]>();
  for (const layer of layers) {
    const key = layer.parentId ?? '';
    const siblings = byParent.get(key);
    if (siblings) siblings.push(layer);
    else byParent.set(key, [layer]);
  }
  return [...byParent.values()];
}

/**
 * The ids of the layers whose clip holds. What lies under a layer is its
 * base and every layer clipped into that base so far, and a clip to one of
 * them holds — so a chain inside one stack survives too. An unclipped layer
 * is the base of what lies above it, and so is a clipped layer nothing
 * holds up: what is clipped to it holds. A group never is a base.
 */
export function heldClips(layers: Layer[]): Set<string> {
  const held = new Set<string>();
  for (const stack of stacksOf(layers)) {
    let under = new Set<string>();
    for (const layer of stack) {
      const to = layer.clipTo;
      if (typeof to === 'string' && under.has(to)) {
        under.add(layer.id);
        held.add(layer.id);
        continue;
      }
      under = layer.isGroup ? new Set<string>() : new Set([layer.id]);
    }
  }
  return held;
}

/**
 * Releases the clips a change broke, in place, and returns the ids released:
 * every clip whose base is gone, and — given `was`, what `heldClips` read
 * before the change — every clip that held then and does not now. A clip
 * already off its base before the change is left as written: it holds by
 * id, and what the change did not cut is not its business. Without `was`,
 * every clip that does not hold is released.
 */
export function settleClipping(layers: Layer[], was?: Set<string>): string[] {
  const now = heldClips(layers);
  const present = new Set(layers.map((l) => l.id));
  const released: string[] = [];
  for (const layer of layers) {
    const to = layer.clipTo;
    if (typeof to !== 'string' || now.has(layer.id)) continue;
    if (was && !was.has(layer.id) && present.has(to)) continue;
    delete layer.clipTo;
    released.push(layer.id);
  }
  return released;
}

/**
 * The base a held clip stands on, following `clipTo` up through the layers
 * that hold. What holds is clipped to a layer that is there, so this ends.
 */
function clipBaseOf(layers: Layer[], held: Set<string>, id: string): string {
  const byId = new Map(layers.map((l) => [l.id, l]));
  let cur = byId.get(id);
  if (!cur) return id;
  while (held.has(cur.id) && typeof cur.clipTo === 'string') {
    const next = byId.get(cur.clipTo);
    if (!next || next === cur) break;
    cur = next;
  }
  return cur.id;
}

/**
 * The clipping stack a gap sits on: the gap directly above `anchor`, the
 * layer a dropped row lands on. Over the top of a stack — the layer above it
 * is not one of its own — the gap has two sides, and `inside` is false;
 * between a base and its first layer, or between two of its layers, it has
 * one. A folder is never a base.
 */
export function stackUnder(layers: Layer[], anchorId: string): { base: string; inside: boolean } | null {
  const at = layers.findIndex((l) => l.id === anchorId);
  if (at < 0) return null;
  const anchor = layers[at];
  if (anchor.isGroup) return null;
  const held = heldClips(layers);
  const above = layers[at + 1];
  const sibling = !!above && (above.parentId ?? '') === (anchor.parentId ?? '');
  if (held.has(anchor.id)) {
    const base = clipBaseOf(layers, held, anchor.id);
    const inside = sibling && held.has(above.id) && clipBaseOf(layers, held, above.id) === base;
    return { base, inside };
  }
  if (sibling && held.has(above.id) && above.clipTo === anchor.id) return { base: anchor.id, inside: true };
  return null;
}

/**
 * The panel's drop: the layers `ids`, in their own order, leave the list and
 * come back directly above `above` (null: at its bottom). `stackUnder` is
 * read before the move, and says what the two sides of a gap over a stack
 * mean: 'join' clips what landed to that base, 'above' leaves it unclipped
 * though it now sits over the stack. Anywhere else the move only settles
 * what it cut (`settleClipping`), as `reorderLayer` does.
 */
export function dropLayers(layers: Layer[], ids: string[], above: string | null, side: 'join' | 'above' | null = null): void {
  const moved = layers.filter((l) => ids.includes(l.id));
  if (!moved.length) return;
  const was = heldClips(layers);
  const stack = side === 'join' && above != null ? stackUnder(layers, above) : null;
  for (const layer of moved) layers.splice(layers.indexOf(layer), 1);
  const at = above == null ? 0 : layers.findIndex((l) => l.id === above) + 1;
  layers.splice(at < 0 ? 0 : at, 0, ...moved);
  const anchor = above == null ? undefined : layers.find((l) => l.id === above);
  for (const layer of moved) {
    // the base itself dropped over its own stack stays the base
    if (layer.isGroup || !anchor || layer.id === stack?.base || (layer.parentId ?? '') !== (anchor.parentId ?? '')) continue;
    if (stack) layer.clipTo = stack.base;
    else if (side === 'above') delete layer.clipTo;
  }
  settleClipping(layers, was);
}

/**
 * The layers a removal of `ids` takes off the document: themselves, and
 * through `parentId` everything under them at any depth — a folder goes with
 * its contents, as Photoshop's "group and contents" does. In stack order
 * among each other, the ids given first. Until 2026-12-09 a folder left its
 * children behind on a `parentId` that named no layer: they rendered nowhere
 * (the compositor walks each parent's subtree), and validation refused the
 * file.
 */
export function removalClosure(layers: Layer[], ids: string[]): string[] {
  const gone = new Set(ids);
  for (let grew = true; grew;) {
    grew = false;
    for (const layer of layers) {
      if (layer.parentId !== undefined && gone.has(layer.parentId) && !gone.has(layer.id)) {
        gone.add(layer.id);
        grew = true;
      }
    }
  }
  return [...gone];
}

/**
 * Takes layers out of the list as `removeLayer` does — a folder with
 * everything under it (`removalClosure`): what was clipped to a layer taken,
 * or cut off by their going, is released. An id that names no layer throws,
 * in the op channel's own words — a batch is never quietly shortened — so
 * the editor passes only what it shows.
 */
export function removeLayers(layers: Layer[], ids: string[]): void {
  for (const id of ids) {
    if (!layers.some((l) => l.id === id)) throw new Error(`op failed: no layer with id "${id}"`);
  }
  const gone = new Set(removalClosure(layers, ids));
  const was = heldClips(layers);
  for (let i = layers.length - 1; i >= 0; i--) if (gone.has(layers[i].id)) layers.splice(i, 1);
  settleClipping(layers, was);
}

/**
 * 剪贴到下层 / 释放剪贴蒙版, as Photoshop's Option-click: a clipped layer
 * is released; otherwise the layer is clipped to the sibling directly below
 * it — that layer when it can be a base, or the base that layer is clipped
 * to. A folder is not a base, and neither is an adjustment. Returns the base
 * it was clipped to, or null.
 */
export function toggleClip(layers: Layer[], id: string): string | null {
  const i = layers.findIndex((l) => l.id === id);
  if (i < 0) return null;
  const layer = layers[i];
  if (layer.isGroup) return null;
  if (typeof layer.clipTo === 'string') {
    delete layer.clipTo;
    return null;
  }
  for (let j = i - 1; j >= 0; j--) {
    const below = layers[j];
    if ((below.parentId ?? '') !== (layer.parentId ?? '')) continue;
    if (below.isGroup) return null;
    const base = typeof below.clipTo === 'string'
      ? below.clipTo
      : below.kind === 'image' || below.kind === 'solid' ? below.id : null;
    if (!base) return null;
    layer.clipTo = base;
    return base;
  }
  return null;
}

/**
 * Layers duplicated together keep their clipping among themselves: a copy
 * of a layer clipped to another of them is clipped to that one's copy. A
 * copy clipped to a layer that was not duplicated keeps its clip as written.
 */
export function relinkCopiedClipping(layers: Layer[], copiesOf: Map<string, string>): void {
  if (copiesOf.size < 2) return;
  const byId = new Map(layers.map((l) => [l.id, l]));
  for (const [original, copy] of copiesOf) {
    const source = byId.get(original)?.clipTo;
    const to = byId.get(copy);
    if (to && !to.isGroup && source !== undefined && copiesOf.has(source)) to.clipTo = copiesOf.get(source)!;
  }
}

/**
 * A layer dropped inside a clipping stack joins it, as in Photoshop: a
 * clipped layer lies right above it, and right below it that layer's base
 * or another layer clipped to the same base. What it was clipped to before
 * does not matter — it takes the base it landed on. Returns whether it
 * joined; `settleClipping` runs after this, over what the move cut.
 */
export function adoptClipping(layers: Layer[], id: string): boolean {
  const i = layers.findIndex((l) => l.id === id);
  if (i < 0) return false;
  const layer = layers[i];
  if (layer.isGroup) return false;
  const sibling = (step: number): Layer | undefined => {
    for (let j = i + step; j >= 0 && j < layers.length; j += step) {
      if ((layers[j].parentId ?? '') === (layer.parentId ?? '')) return layers[j];
    }
    return undefined;
  };
  const source = sibling(1)?.clipTo;
  const below = sibling(-1);
  if (typeof source !== 'string' || source === id || !below || below.isGroup) return false;
  if (below.id !== source && below.clipTo !== source) return false;
  layer.clipTo = source;
  return true;
}
