/**
 * Free Transform on an unlinked mask: the mask target owns the gesture even
 * when the layer has no transform, and only maskPlacement may change.
 * Run: npx tsx test/mask-transform.test.ts
 */
import { Tools } from '../editor/src/tools.js';
import type { DocumentModel } from '../editor/src/document.js';
import type { Viewport } from '../editor/src/viewport.js';
import type { Layer, Manifest } from '../src/types.js';

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}
let passed = 0, failed = 0;
async function test(name: string, fn: () => Promise<void> | void): Promise<void> {
  try { await fn(); passed++; console.log(`  ok  ${name}`); }
  catch (e) { failed++; console.error(`FAIL  ${name}\n      ${e instanceof Error ? e.message : String(e)}`); }
}

function fixture(maskLinked = false, withLayerTransform = true, selected = false) {
  const layer: Layer = {
    id: 'l1', kind: 'image', name: 'photo', imageFile: 'photo.png',
    ...(withLayerTransform ? { transform: { x: 5, y: 6, width: 300, height: 200, rotation: 0 } } : {}),
    mask: {
      file: 'mask.png', enabled: true, linked: true, maskLinked,
      ...(maskLinked ? {} : { maskPlacement: { x: 100, y: 80, width: 120, height: 90 } }),
    },
  };
  const manifest: Manifest = { format: 'compo-project', version: 28, canvas: { width: 500, height: 400 }, layers: [layer] };
  const history: string[] = [];
  let recomposes = 0;
  const doc = {
    manifest,
    layers: manifest.layers,
    activeLayerId: layer.id,
    assets: new Map(),
    activeLayer: () => manifest.layers[0],
    selectionIds: () => (selected ? [layer.id] : []) as string[],
    snapshot: () => JSON.stringify(doc.manifest),
    pushManifestHistory: (_before: string, label: string) => history.push(label),
    recompose: () => { recomposes++; },
    notify: () => {},
  } as unknown as DocumentModel;
  doc.activeLayer = () => doc.manifest?.layers[0] ?? null;
  const viewport = {
    zoom: 1,
    toDoc: (x: number, y: number) => ({ x, y }),
    toScreen: (x: number, y: number) => ({ x, y }),
  } as unknown as Viewport;
  const status: string[] = [];
  const tools = new Tools(doc, viewport, (s) => status.push(s));
  tools.moveMaskOnly = true;
  return { tools, doc, layer, manifest, history, status, recomposes: () => recomposes };
}

await test('an unlinked mask enters Free Transform without a layer transform', () => {
  const f = fixture(false, false);
  f.tools.setTool('transform');
  assert(f.tools.transforming, 'transform mode did not open');
  assert(!f.layer.transform, 'the layer grew a transform just to show the mask box');
});

await test('the transform handles sit on the mask rect, not the layer rect', () => {
  const f = fixture();
  f.tools.setTool('transform');
  assert(f.tools.cursorAt(220, 170) !== 'move', 'the mask corner has no resize cursor');
  assert(f.tools.cursorAt(5, 6) === 'move', 'the layer corner still has a transform handle');
});

await test('dragging inside the mask box translates only maskPlacement', () => {
  const f = fixture();
  const original = JSON.stringify(f.layer.transform);
  f.tools.setTool('transform');
  f.tools.pointerDown(150, 120, 0, { ctrl: false });
  f.tools.pointerMove(170, 140, { shift: false, alt: false });
  f.tools.pointerUp();
  assert(f.layer.mask!.maskPlacement!.x === 120 && f.layer.mask!.maskPlacement!.y === 100, `placement moved to ${JSON.stringify(f.layer.mask!.maskPlacement)}`);
  assert(JSON.stringify(f.layer.transform) === original, 'the layer transform changed');
  assert(f.history.at(-1) === '变换蒙版', `history label ${f.history.at(-1)}`);
});

await test('dragging the bottom-right handle scales only maskPlacement', () => {
  const f = fixture();
  const original = JSON.stringify(f.layer.transform);
  f.tools.setTool('transform');
  f.tools.pointerDown(220, 170, 0, { ctrl: false });
  f.tools.pointerMove(260, 200, { shift: false, alt: false });
  f.tools.pointerUp();
  const p = f.layer.mask!.maskPlacement!;
  assert(p.x === 100 && p.y === 80 && p.width === 160 && p.height === 120, `placement scaled to ${JSON.stringify(p)}`);
  assert(JSON.stringify(f.layer.transform) === original, 'the layer transform changed');
  assert(f.history.at(-1) === '变换蒙版', `history label ${f.history.at(-1)}`);
});

await test('cancel restores the mask rect and leaves the layer alone', () => {
  const f = fixture();
  f.tools.setTool('transform');
  f.tools.pointerDown(150, 120, 0, { ctrl: false });
  f.tools.pointerMove(180, 150, { shift: false, alt: false });
  f.tools.cancelTransform();
  const p = f.doc.activeLayer()!.mask!.maskPlacement!;
  assert(p.x === 100 && p.y === 80 && p.width === 120 && p.height === 90, `cancel left ${JSON.stringify(p)}`);
  assert(!f.tools.transforming, 'cancel did not leave transform mode');
});

await test('a linked mask under the mask target transforms the layer, as without the mask target', () => {
  const f = fixture(true, true, true); // the layer is selected, as it is when its mask is the paint target
  f.tools.setTool('transform');
  assert(f.tools.transforming, 'Free Transform did not open on the layer');
  // a press in the layer box moves the layer; the linked mask goes with it
  f.tools.pointerDown(150, 120, 0, { ctrl: false });
  f.tools.pointerMove(170, 140, { shift: false, alt: false });
  f.tools.pointerUp();
  assert(f.layer.transform?.x === 25 && f.layer.transform?.y === 26, `the layer is at ${JSON.stringify(f.layer.transform)}`);
  assert(f.layer.mask?.maskPlacement === undefined, 'a linked mask grew a placement of its own');
  assert(f.history.at(-1) === '变换图层', `history label ${f.history.at(-1)}`);
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
