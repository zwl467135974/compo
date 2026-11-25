/**
 * The dependency cone of a set of layers (the iteration list's 3.4): what a
 * change to those layers can alter the look of, and what they need around
 * them to look like themselves. The editor's incremental compositor
 * recomputes exactly this after an edit; on the agent's surface it is what
 * a `preview: 'cone'` renders, so a small edit in a large document does not
 * pay for the whole stack.
 *
 * Pure and dual-target: a manifest in, layer ids out, in stack order.
 */
import type { Manifest } from './types.js';

/**
 * The touched layers, their groups (opacity, masks and placement come down
 * through a group), what they borrow pixels from (`clipTo` bases, live-mask
 * sources — with their own groups), and what borrows from them (a layer
 * clipped to or live-masked by a cone member, with its groups).
 */
export function dependencyCone(m: Manifest, touched: Iterable<string>): string[] {
  const byId = new Map(m.layers.map((l) => [l.id, l]));
  const inCone = new Set<string>();
  const add = (id: string | undefined): void => {
    const layer = id === undefined ? undefined : byId.get(id);
    if (!layer || inCone.has(layer.id)) return;
    inCone.add(layer.id);
    add(layer.parentId);
    add(layer.clipTo);
    add(layer.maskSourceId);
  };
  for (const id of touched) add(id);
  // what borrows from the cone changes with it, and may lend on in turn
  for (let grew = true; grew;) {
    grew = false;
    for (const l of m.layers) {
      if (inCone.has(l.id)) continue;
      const borrows = (l.clipTo !== undefined && inCone.has(l.clipTo)) || (l.maskSourceId !== undefined && inCone.has(l.maskSourceId));
      if (borrows) {
        add(l.id);
        grew = true;
      }
    }
  }
  return m.layers.filter((l) => inCone.has(l.id)).map((l) => l.id);
}
