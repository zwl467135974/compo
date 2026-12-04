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
