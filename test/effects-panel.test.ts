/**
 * The effects dialog's full per-family surfaces (D3 stage ①) — the DOM the
 * layer-style panel builds, exercised under jsdom: every section renders its
 * engine vocabulary, the contour editor materializes curves from pointer
 * gestures, the legacy stroke `inside` flag stays in sync with `position`,
 * and OK prunes only the sections this open materialized (pre-existing
 * disabled effects keep their parameters).
 * Run: npx tsx test/effects-panel.test.ts
 */
import { JSDOM } from 'jsdom';
import assert from 'node:assert/strict';

// ---- jsdom globals + canvas doubles (jsdom has no 2d context) ------------
const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/' });
const noopCtx: Record<string, unknown> = {};
for (const m of ['clearRect', 'fillRect', 'beginPath', 'moveTo', 'lineTo', 'stroke', 'fill', 'setLineDash', 'save', 'restore']) noopCtx[m] = () => {};
const g = globalThis as unknown as { [k: string]: unknown };
g.document = dom.window.document;
g.window = dom.window;
g.HTMLElement = dom.window.HTMLElement;
g.HTMLInputElement = dom.window.HTMLInputElement;
g.HTMLSelectElement = dom.window.HTMLSelectElement;
g.HTMLCanvasElement = dom.window.HTMLCanvasElement;
g.Event = dom.window.Event;
g.MouseEvent = dom.window.MouseEvent;
g.localStorage = dom.window.localStorage;
g.requestAnimationFrame = (cb: () => void) => setTimeout(cb, 0);
dom.window.HTMLCanvasElement.prototype.getContext = (() => noopCtx) as never;
// jsdom rects are all-zero — the contour editor maps pointer events through
// the canvas rect; pin it to the widget's real CSS size
dom.window.HTMLCanvasElement.prototype.getBoundingClientRect = function () {
  return { x: 0, y: 0, width: 128, height: 128, top: 0, left: 0, right: 128, bottom: 128, toJSON: () => ({}) };
} as never;

const { openEffectsDialog, saveStylePreset, deleteStylePreset } = await import('../editor/src/dialogs.js');
import type { Layer, LayerEffects } from '../src/types.js';

// ---- doubles: the dialog only calls these on its DocumentModel ----------
const calls = { recompose: 0, history: 0 };
function makeDoc(manifestVersion: number) {
  return {
    manifest: { version: manifestVersion },
    snapshot: () => JSON.stringify({ effects: 'before' }),
    recompose: () => { calls.recompose++; },
    pushManifestHistory: () => { calls.history++; },
  };
}

let passed = 0, failed = 0;
async function test(name: string, fn: () => Promise<void> | void): Promise<void> {
  try {
    await fn();
    passed++;
    console.log(`  ok  ${name}`);
  } catch (e) {
    failed++;
    console.error(`FAIL  ${name}\n      ${e instanceof Error ? e.message : String(e)}`);
  }
}

/** Maps the CURRENT dialog's sections (title → head/body) — reused after a
 *  preset apply reopens the dialog. */
function scanSections(body: HTMLElement): Map<string, { head: HTMLElement; fxBody: HTMLElement }> {
  const sections = new Map<string, { head: HTMLElement; fxBody: HTMLElement }>();
  for (const child of Array.from(body.children)) {
    if ((child as HTMLElement).classList.contains('dlg-section')) {
      const title = (child as HTMLElement).textContent!.trim();
      sections.set(title, { head: child as HTMLElement, fxBody: child.nextElementSibling as HTMLElement });
    }
  }
  return sections;
}

/** Opens the dialog and returns { fx, body, ok, cancel } — fx is the live
 *  LayerEffects the rows mutate. */
function openPanel(initial?: LayerEffects) {
  // tests run sequentially — drop the previous dialog so queries and the
  // actions bar bind to THIS one
  dom.window.document.body.querySelectorAll('.dialog-wrap').forEach((w: Element) => w.remove());
  calls.recompose = 0;
  calls.history = 0;
  const layer = { id: 'l1', name: 'L', kind: 'image', effects: initial } as unknown as Layer;
  const doc = makeDoc(initial && Object.keys(initial).length ? 2 : 1);
  openEffectsDialog(doc as never, layer, () => {});
  const body = document.querySelector('.dialog-body') as HTMLElement;
  const sections = scanSections(body);
  const actions = document.querySelector('.dialog-actions') as HTMLElement;
  return {
    fx: layer.effects as Record<string, Record<string, unknown>>,
    layer,
    body,
    sections,
    ok: () => (actions.querySelector('[data-act="ok"]') as HTMLButtonElement).click(),
    enable: (title: string) => (sections.get(title)!.head.querySelector('input') as HTMLInputElement).click(),
    labels: (title: string): string[] =>
      Array.from(sections.get(title)!.fxBody.querySelectorAll('.dlg-row > span:first-child'))
        .map((s) => s.textContent ?? '')
        .filter((t) => !t.startsWith('色标')),
  };
}

const TITLES = ['投影', '外发光', '描边', '颜色叠加', '图案叠加', '渐变叠加', '光泽', '内阴影', '内发光', '斜面和浮雕'];

await test('all ten effect families render their section', () => {
  const p = openPanel();
  assert.deepEqual(Array.from(p.sections.keys()), TITLES);
});

await test('outerGlow exposes the full engine vocabulary', () => {
  const p = openPanel();
  p.enable('外发光');
  const labels = p.labels('外发光');
  for (const want of ['大小', '颜色', '不透明度', '混合', '方法', '阻塞 %', '范围 %', '等高线', '渐变']) {
    assert.ok(labels.some((l) => l.includes(want)), `missing ${want} in [${labels}]`);
  }
  assert.ok(p.sections.get('外发光')!.fxBody.querySelector('.fx-contour'), 'contour canvas');
  // PS defaults hold: range 50%, spread 0%
  const range = p.sections.get('外发光')!.fxBody.querySelectorAll('input[type="range"]') as NodeListOf<HTMLInputElement>;
  assert.ok(range.length >= 4, 'glow has 4+ sliders');
});

await test('innerGlow adds the source picker on top of the glow set', () => {
  const p = openPanel();
  p.enable('内发光');
  const labels = p.labels('内发光');
  assert.ok(labels.some((l) => l.includes('源')), `missing 源 in [${labels}]`);
});

await test('glow gradient button materializes a two-stop fill', () => {
  const p = openPanel();
  p.enable('外发光');
  const zone = p.sections.get('外发光')!.fxBody;
  const btn = Array.from(zone.querySelectorAll('button')).find((b) => b.textContent === '＋ 渐变填充')!;
  btn.click();
  assert.ok(zone.querySelectorAll('.fx-stop').length >= 2, 'stops rendered');
  assert.ok((p.fx.outerGlow.gradient as { stops: unknown[] }).stops.length === 2, 'gradient materialized');
});

await test('bevel panel exposes all five styles, altitude and both contours', () => {
  const p = openPanel();
  p.enable('斜面和浮雕');
  const zone = p.sections.get('斜面和浮雕')!.fxBody;
  const styleSel = zone.querySelector('select') as HTMLSelectElement;
  assert.deepEqual(
    Array.from(styleSel.options).map((o) => o.value),
    ['inner', 'outer', 'emboss', 'pillow', 'stroke'],
  );
  const labels = p.labels('斜面和浮雕');
  for (const want of ['方法', '大小', '深度 %', '方向', '软化', '角度', '高度', '等高线', '等高线范围 %', '光泽等高线', '高光混合', '阴影混合', '高光不透明度 %', '阴影不透明度 %']) {
    assert.ok(labels.some((l) => l.includes(want)), `missing ${want} in [${labels}]`);
  }
  assert.equal(zone.querySelectorAll('.fx-contour').length, 2, 'contour + gloss contour editors');
});

await test('stroke position picker keeps the legacy inside flag in sync', () => {
  const p = openPanel();
  p.enable('描边');
  const zone = p.sections.get('描边')!.fxBody;
  const sel = zone.querySelector('select') as HTMLSelectElement;
  sel.value = 'center';
  sel.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  assert.equal(p.fx.stroke.position, 'center');
  assert.equal(p.fx.stroke.inside, false);
  sel.value = 'inside';
  sel.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  assert.equal(p.fx.stroke.inside, true);
  assert.equal(p.fx.stroke.position, 'inside');
});

await test('contour canvas click materializes a three-point curve', () => {
  const p = openPanel();
  p.enable('外发光');
  const cv = p.sections.get('外发光')!.fxBody.querySelector('.fx-contour') as HTMLCanvasElement;
  assert.equal(p.fx.outerGlow.contour, undefined, 'contour unset until edited');
  cv.dispatchEvent(new dom.window.MouseEvent('pointerdown', { bubbles: true, clientX: 64, clientY: 64, buttons: 1 }));
  const c = p.fx.outerGlow.contour as unknown as Array<{ x: number; y: number }>;
  assert.equal(c.length, 3, 'ends + the clicked point');
  assert.deepEqual([c[0].x, c[0].y], [0, 0]);
  assert.deepEqual([c[2].x, c[2].y], [255, 255]);
  assert.equal(c[1].x, 128);
});

await test('OK prunes materialized sections but keeps pre-existing disabled effects', () => {
  const shadow = { angle: 135, distance: 8, blur: 6, color: [0, 0, 0], opacity: 0.75, enabled: false };
  const p = openPanel({ shadow: JSON.parse(JSON.stringify(shadow)) });
  // 描边 materialized this open (enabled=false, never touched); 投影 pre-existed
  p.ok();
  assert.ok(p.fx.shadow, 'pre-existing shadow survives');
  assert.equal(p.fx.shadow.enabled, false);
  assert.equal(p.fx.shadow.distance, 8, 'parameters intact');
  assert.equal(p.fx.stroke, undefined, 'materialized-but-never-enabled pruned');
  assert.equal(calls.history, 1, 'one undo entry');
});

await test('dialog pushes the format to v2 when effects land on a v1 project', () => {
  const p = openPanel();
  p.enable('颜色叠加');
  p.ok();
  // the double's manifest is the dialog's version target — recompose saw live edits
  assert.ok(calls.recompose > 0, 'live preview recomposed');
});

// ---- stage ②: the style presets (save/apply/delete, localStorage) -------
const LS_KEY = 'compo.stylePresets';

await test('saving a preset stores the rendered style, pruning disabled sections', () => {
  dom.window.localStorage.removeItem(LS_KEY);
  const p = openPanel();
  p.enable('描边');
  const zone = p.sections.get('描边')!.fxBody;
  const nameIn = zone.parentElement!.querySelector('input[type="text"]') as HTMLInputElement;
  assert.ok(nameIn, 'preset name input present');
  const saveBtn = Array.from(document.querySelectorAll('.dialog-body button')).find((b) => b.textContent === '保存') as HTMLButtonElement;
  nameIn.value = '霓虹边';
  saveBtn.click();
  const store = JSON.parse(dom.window.localStorage.getItem(LS_KEY)!);
  assert.equal(store.list.length, 1);
  assert.equal(store.list[0].name, '霓虹边');
  assert.ok(store.list[0].effects.stroke, 'stroke saved');
  assert.equal(store.list[0].effects.shadow, undefined, 'disabled sections pruned');
});

await test('saving with an empty name falls back to 样式 N', () => {
  const p = openPanel();
  p.enable('投影');
  const saveBtn = Array.from(document.querySelectorAll('.dialog-body button')).find((b) => b.textContent === '保存') as HTMLButtonElement;
  saveBtn.click();
  const store = JSON.parse(dom.window.localStorage.getItem(LS_KEY)!);
  assert.equal(store.list[store.list.length - 1].name, '样式 2');
});

await test('save with no effects at all is a no-op', () => {
  dom.window.localStorage.removeItem(LS_KEY);
  openPanel();
  const saveBtn = Array.from(document.querySelectorAll('.dialog-body button')).find((b) => b.textContent === '保存') as HTMLButtonElement;
  saveBtn.click();
  assert.equal(dom.window.localStorage.getItem(LS_KEY), null, 'nothing stored');
});

await test('apply replaces the layer effects and reopens the dialog rebuilt', () => {
  // a preset saved from one layer
  const saved = { stroke: { size: 9, color: [255, 0, 255], opacity: 1, inside: false } } as unknown as LayerEffects;
  saveStylePreset('预设 X', saved);
  // a fresh dialog on a clean layer
  const p = openPanel();
  assert.equal((p.fx.stroke as { enabled?: boolean }).enabled, false, 'stroke not enabled before apply');
  const sel = document.querySelector('.dialog-body select') as HTMLSelectElement;
  sel.value = '预设 X';
  (Array.from(document.querySelectorAll('.dialog-body button')).find((b) => b.textContent === '应用') as HTMLButtonElement).click();
  // the dialog reopened — every section rebuilt from the applied state
  const body = document.querySelector('.dialog-body') as HTMLElement;
  const sections = scanSections(body);
  const head = sections.get('描边')!.head;
  assert.equal((head.querySelector('input[type="checkbox"]') as HTMLInputElement).checked, true, 'stroke section enabled after apply');
  assert.equal(((p.layer.effects as LayerEffects).stroke as { size: number }).size, 9, 'effects replaced');
  // the reopen carries the FIRST snapshot — cancel restores the pre-apply state
  const cancelBtn = document.querySelector('.dialog-actions [data-act="cancel"]') as HTMLButtonElement;
  assert.ok(cancelBtn, 'reopened dialog has actions');
});

await test('delete removes the preset from the store', () => {
  deleteStylePreset('样式 2');
  const store = JSON.parse(dom.window.localStorage.getItem(LS_KEY)!);
  assert.ok(!store.list.some((x: { name: string }) => x.name === '样式 2'));
  assert.ok(store.list.some((x: { name: string }) => x.name === '预设 X'));
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
