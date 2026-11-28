/**
 * Strokes from a direction field — the editor side (the iteration list's
 * 3.9):
 *   顺着场铺笔触…   the flow measured on a picture's own pixels, planned as
 *                   strokes, previewed before anything is written, and
 *                   written as a layer that carries the recipe — the op's
 *                   kernel (`src/paint/field-strokes.ts`), landed through the
 *                   document model
 *
 * The editor writes what the op's `bake: 'native'` writes, through the same
 * records replayed by the same paint engine (its wasm shell here, the native
 * binary there) — so a layer written from the dialog and one written by the
 * op are the same pixels. Stored stroke records are what the op writes
 * without `bake`; a browser page keeps them out of the layer because a
 * region's strokes run to tens of thousands, past the cap of strokes-as-data.
 */
import { FIELD_STROKE_DEFAULTS, fieldStrokeParams, rasterizeFieldStrokes, replayFieldStrokes, runFieldStrokes, type FieldStrokeAsk, type FieldStrokeResult } from '../../src/paint/field-strokes.js';
import { encodeRgbaPng } from '../../src/channel-pack.js';
import type { Layer, LayerRecipe } from '../../src/types.js';
import type { DocumentModel } from './document.js';
import { loadLayerPicture } from './compare.js';
import { openShell } from './dialogs.js';
import { fillRegionOptions, regionPlane, row, shortId } from './solid.js';
import { warmV2 } from './v2-brush.js';

export interface FieldStrokesDeps {
  doc: DocumentModel;
  activeLayerId: () => string | null;
  /** the active selection as a doc-space plane (0..255), null when there is none */
  selectionPlane: () => Promise<Uint8Array | null>;
  toast: (text: string, holdMs?: number) => void;
}

const numberInput = (min: string, max: string, value: string, step = '1', width = '64px'): HTMLInputElement => {
  const input = document.createElement('input');
  input.className = 'dlg-input';
  input.type = 'number';
  input.min = min;
  input.max = max;
  input.step = step;
  input.value = value;
  input.style.width = width;
  return input;
};
const n = (input: HTMLInputElement): number => Number(input.value);
/** a label with one number input, or a pair "min – max" */
const numberRow = (parent: HTMLElement, label: string, inputs: HTMLInputElement[], unit = ''): void => {
  const line = document.createElement('div');
  line.className = 'dlg-inline';
  line.append(...inputs.flatMap((el, k) => (k ? [document.createTextNode(' – '), el] : [el])));
  if (unit) line.append(document.createTextNode(unit));
  row(parent, label, line);
};
const rgb = (c: [number, number, number]): string => `rgb(${c[0]},${c[1]},${c[2]})`;
/** the DOM's ImageData wants a buffer that is certainly not shared; every buffer here is one this page made */
const imageOf = (d: Uint8ClampedArray, w: number, h: number): ImageData => new ImageData(d as Uint8ClampedArray<ArrayBuffer>, w, h);

/** 图层 › 顺着场铺笔触… — plan strokes along the direction field measured on
 *  a layer's own pixels and write them as a baked layer above it. With
 *  `recipe`, the dialog opens again set from a layer's recipe (the iteration
 *  list's 3.10): same settings, and the write lands as a new layer. */
export function openFieldStrokesDialog(deps: FieldStrokesDeps, opts: { recipe?: LayerRecipe; layerName?: string } = {}): void {
  const { doc } = deps;
  const m = doc.manifest;
  if (!m) return;
  if (!doc.dir) {
    deps.toast('先保存项目——笔触图层的像素要写进项目文件夹', 4000);
    return;
  }
  const sources = doc.layers.filter((l) => l.kind === 'image' && !l.isGroup && l.imageFile);
  if (sources.length === 0) {
    deps.toast('没有带像素的图层可作来源');
    return;
  }
  const { body, close } = openShell('顺着场铺笔触');
  const dialog = body.closest('.dialog') as HTMLElement;
  const W = m.canvas.width;
  const H = m.canvas.height;

  const sourceSel = document.createElement('select');
  sourceSel.className = 'dlg-input';
  for (const l of sources) {
    const o = document.createElement('option');
    o.value = l.id;
    o.textContent = l.name ?? l.id;
    sourceSel.append(o);
  }
  sourceSel.value = sources.find((l) => l.id === deps.activeLayerId())?.id ?? sources[sources.length - 1].id;
  row(body, '方向来源', sourceSel);

  const regionSel = document.createElement('select');
  regionSel.className = 'dlg-input';
  const buildRegions = (): void => fillRegionOptions(regionSel, doc, sourceSel.value, '来源图层自身的像素（透明处除外）');
  buildRegions();
  sourceSel.addEventListener('change', () => { buildRegions(); nameIn.value = defaultName(); void refresh(); });
  row(body, '区域', regionSel);

  const paletteSel = document.createElement('select');
  paletteSel.className = 'dlg-input';
  const buildPalette = (): void => {
    paletteSel.textContent = '';
    const same = document.createElement('option');
    same.value = '';
    same.textContent = '与方向来源相同';
    paletteSel.append(same);
    for (const l of sources) {
      if (l.id === sourceSel.value) continue;
      const o = document.createElement('option');
      o.value = l.id;
      o.textContent = `取自「${l.name ?? l.id}」`;
      paletteSel.append(o);
    }
  };
  buildPalette();
  const bandsIn = numberInput('2', '12', '5');
  const paletteLine = document.createElement('div');
  paletteLine.className = 'dlg-inline';
  paletteSel.style.flex = '1';
  paletteLine.append(paletteSel, document.createTextNode(' 色阶数 '), bandsIn);
  row(body, '色板', paletteLine);

  // the numbers in two columns: the preview under them is the point of the
  // dialog, and one row per number pushed it below the dialog's height
  const grid = document.createElement('div');
  grid.style.cssText = 'display:grid; grid-template-columns:1fr 1fr; gap:2px 14px;';
  body.append(grid);
  const radiusIn = numberInput('0', '200', '6', '1', '56px');
  radiusIn.title = '结构张量的平均半径：大 = 顺着更大的形态，小 = 贴着细节';
  numberRow(grid, '平均半径', [radiusIn], 'px');
  const spacingIn = numberInput('0.5', '400', '4', '0.5', '56px');
  spacingIn.title = '种子之间的距离：小 = 密';
  numberRow(grid, '间距', [spacingIn], 'px');
  const lenMin = numberInput('1', '4000', '12', '1', '46px');
  const lenMax = numberInput('1', '4000', '30', '1', '46px');
  numberRow(grid, '长度', [lenMin, lenMax], 'px');
  const widMin = numberInput('0.5', '200', '1', '0.5', '46px');
  const widMax = numberInput('0.5', '200', '2', '0.5', '46px');
  numberRow(grid, '宽度', [widMin, widMax], 'px');
  const opMin = numberInput('1', '100', '35', '1', '46px');
  const opMax = numberInput('1', '100', '65', '1', '46px');
  numberRow(grid, '不透明度', [opMin, opMax], '%');
  const hardIn = numberInput('0', '100', '85', '1', '56px');
  numberRow(grid, '硬度', [hardIn], '%');

  // the op's other knobs, under a toggle: their defaults serve most pictures
  // and the preview is the point of the dialog, but "no direction here" is
  // answered by 一致度, not by leaving for the op
  const stepIn = numberInput('0.5', '50', '2', '0.5', '56px');
  stepIn.title = '每一步沿方向场走的距离：小 = 贴得更紧，也慢';
  const cohIn = numberInput('0', '1', '0.1', '0.01', '56px');
  cohIn.title = '方向的一致度低于这个值就停笔：调低它，没有明显方向的区域也会下笔';
  const taperIn = numberInput('0', '1', '0.6', '0.05', '56px');
  taperIn.title = '两端收细：0 = 全程一样粗，1 = 两端收到没有';
  const jitterIn = numberInput('0', '128', '6', '1', '56px');
  jitterIn.title = '每一笔颜色的亮度抖动';
  const shiftIn = numberInput('0', '1', '0.2', '0.05', '56px');
  shiftIn.title = '一笔取相邻色阶颜色的机会：色板活一点';
  const erodeIn = numberInput('0', '200', '0', '1', '56px');
  erodeIn.title = '下笔处离区域边缘至少这么远：0 = 自动（最宽笔刷的一半 + 1）';
  const toneIn = numberInput('0', '255', '0', '1', '56px');
  toneIn.title = '亮度低于这个值的地方不下笔：褶皱里的暗笔是一团污，不是明暗';
  const more = document.createElement('button');
  more.textContent = '更多参数 ▸';
  more.style.whiteSpace = 'nowrap';
  more.title = '步长、一致度、收细、抖动、换档、离边、暗处';
  const moreGrid = document.createElement('div');
  moreGrid.style.cssText = 'display:none; grid-template-columns:1fr 1fr; gap:2px 14px;';
  numberRow(moreGrid, '步长', [stepIn], 'px');
  numberRow(moreGrid, '一致度', [cohIn]);
  numberRow(moreGrid, '收细', [taperIn]);
  numberRow(moreGrid, '抖动', [jitterIn]);
  numberRow(moreGrid, '换档', [shiftIn]);
  numberRow(moreGrid, '离边', [erodeIn], 'px');
  numberRow(moreGrid, '暗处', [toneIn]);
  const moreLine = document.createElement('div');
  moreLine.className = 'dlg-inline';
  moreLine.append(more);
  body.append(grid, moreLine, moreGrid);
  let moreOpen = false;
  const showMore = (open: boolean): void => {
    moreOpen = open;
    moreGrid.style.display = open ? 'grid' : 'none';
    more.textContent = open ? '更多参数 ▾' : '更多参数 ▸';
  };
  more.addEventListener('click', () => showMore(!moreOpen));

  const seedIn = numberInput('0', '2147483647', '7', '1', '64px');
  const reroll = document.createElement('button');
  reroll.textContent = '换一个';
  reroll.style.whiteSpace = 'nowrap';
  reroll.title = '同一个种子写出的笔画永远一样；换一个就是另一幅';
  const seedLine = document.createElement('div');
  seedLine.className = 'dlg-inline';
  seedLine.append(seedIn, document.createTextNode(' '), reroll);
  row(grid, '种子', seedLine);
  reroll.addEventListener('click', () => {
    seedIn.value = String(Math.floor(Math.random() * 1000000));
    void refresh();
  });

  const nameIn = document.createElement('input');
  nameIn.className = 'dlg-input';
  nameIn.style.minWidth = '0';
  const defaultName = (): string => `${(doc.layers.find((l) => l.id === sourceSel.value)?.name ?? '笔触').replace(/[·]/g, '')}·笔触`;
  nameIn.value = defaultName();
  row(grid, '名称', nameIn);
  // a half-width cell: a shorter label and a tighter row
  for (const r of [grid, moreGrid].flatMap((g) => [...g.querySelectorAll<HTMLElement>('.dlg-row')])) {
    r.style.marginBottom = '4px';
    const label = r.querySelector<HTMLElement>('span:first-child');
    if (label) label.style.width = '58px';
  }
  if (opts.recipe?.op === 'fieldStrokes') {
    // every control takes the recorded value; the write lands as a new layer
    const p = opts.recipe.params as Record<string, unknown>;
    const palette = p.palette as { from?: string; bands?: number } | undefined;
    const has = (sel: HTMLSelectElement, value: string): boolean => [...sel.options].some((o) => o.value === value);
    const pair = (v: unknown, a: HTMLInputElement, b: HTMLInputElement, scale = 1): void => {
      const [lo, hi] = Array.isArray(v) ? [v[0], v[1]] : [v, v];
      if (typeof lo === 'number' && typeof hi === 'number') { a.value = String(lo * scale); b.value = String(hi * scale); }
    };
    const single = (v: unknown, el: HTMLInputElement, scale = 1): void => { if (typeof v === 'number') el.value = String(v * scale); };
    if (typeof p.source === 'string' && has(sourceSel, p.source)) sourceSel.value = p.source;
    buildRegions();
    buildPalette();
    const mask = p.mask as { layer: string; channel?: string } | undefined;
    const ask = mask ? `${mask.channel === 'alpha' ? 'alpha' : 'mask'}:${mask.layer}` : '';
    if (has(regionSel, ask)) regionSel.value = ask;
    if (palette?.from && has(paletteSel, palette.from)) paletteSel.value = palette.from;
    if (palette?.bands) bandsIn.value = String(palette.bands);
    single(p.radius, radiusIn);
    single(p.spacing, spacingIn);
    pair(p.length, lenMin, lenMax);
    pair(p.width, widMin, widMax);
    pair(p.opacity, opMin, opMax, 100);
    single(p.hardness, hardIn, 100);
    single(p.step, stepIn);
    single(p.minCoherence, cohIn);
    single(p.taper, taperIn);
    single(p.jitter, jitterIn);
    single(p.shift, shiftIn);
    single(p.erode, erodeIn);
    single(p.toneBelow, toneIn);
    // a recipe that leaned on these shows them (a recipe records the erode
    // its run resolved to, so the auto rule is applied again here)
    const d = FIELD_STROKE_DEFAULTS;
    const autoErode = Math.max(1, Math.round(n(widMax) / 2) + 1);
    if (n(stepIn) !== d.step || n(cohIn) !== d.minCoherence || n(taperIn) !== d.taper || n(jitterIn) !== d.jitter
      || n(shiftIn) !== d.shift || n(toneIn) !== d.toneBelow || (n(erodeIn) !== 0 && n(erodeIn) !== autoErode)) showMore(true);
    seedIn.value = String(opts.recipe.seed ?? p.seed ?? 7);
    nameIn.value = opts.layerName ? `${opts.layerName}·重做` : defaultName();
  }

  // the plan over the dimmed source, before anything is written. The palette
  // it measured and the count come first: on a short screen the preview's
  // bottom is what scrolls away, not the decision
  const preview = document.createElement('canvas');
  preview.style.cssText = 'display:block; background:#202020; border:1px solid var(--line); border-radius:3px;';
  const strip = document.createElement('div');
  strip.style.cssText = 'display:flex; gap:4px; min-height:22px; margin:6px 0 2px; flex-wrap:wrap;';
  const say = document.createElement('p');
  say.className = 'hint';
  body.append(strip, say, preview);

  const ask = (): FieldStrokeAsk => ({
    radius: n(radiusIn), spacing: n(spacingIn), length: [n(lenMin), n(lenMax)], width: [n(widMin), n(widMax)],
    opacity: [n(opMin) / 100, n(opMax) / 100], hardness: n(hardIn) / 100, seed: Math.trunc(n(seedIn)),
    step: n(stepIn), minCoherence: n(cohIn), taper: n(taperIn), jitter: n(jitterIn), shift: n(shiftIn),
    erode: n(erodeIn), toneBelow: n(toneIn),
  });

  /** a layer's pixels at document size, kept while the dialog is open */
  const pictures = new Map<string, Promise<Uint8ClampedArray>>();
  const pixelsOf = (id: string): Promise<Uint8ClampedArray> => {
    let p = pictures.get(id);
    if (!p) {
      p = loadLayerPicture(doc, id).then((pic) => {
        if (!pic) throw new Error(`读不到图层「${doc.layers.find((l) => l.id === id)?.name ?? id}」的像素`);
        return pic.getContext('2d')!.getImageData(0, 0, W, H).data;
      }).catch((e: unknown) => { pictures.delete(id); throw e; });
      pictures.set(id, p);
    }
    return p;
  };

  let reading: FieldStrokeResult | null = null;
  let run = 0;
  const refresh = async (): Promise<void> => {
    const my = ++run;
    try {
      // the parameters are checked before any pixel is read: a typo in a box
      // is told apart from a picture that has no direction in it
      fieldStrokeParams(ask());
      const source = await pixelsOf(sourceSel.value);
      const regionAsk = regionSel.value;
      const region = await regionPlane(doc, regionAsk, deps.selectionPlane, W, H);
      const bands = Math.max(2, Math.min(12, Math.round(n(bandsIn))));
      const result = runFieldStrokes({
        source, region, w: W, h: H, params: ask(),
        palette: { from: paletteSel.value ? await pixelsOf(paletteSel.value) : undefined, bands },
      });
      if (my !== run) return;
      reading = result;
      const { plan, params } = result;
      sheet = toSheet(source);
      // a window the user dragged stays put across a slider; a new subject
      // (another source, another region) opens round its strokes again
      if (!viewPinned) recentre(result);
      const win = draw(result);
      strip.textContent = '';
      for (const s of result.plan.stops) {
        const chip = document.createElement('div');
        chip.style.cssText = `width:34px; height:20px; border-radius:3px; background:${rgb(s.color)}; border:1px solid var(--line);`;
        chip.title = `亮度 ${Math.round(s.level)}：${s.color.join(', ')}`;
        strip.append(chip);
      }
      say.textContent = plan.strokes.length
        ? `${plan.strokes.length} 笔，间距 ${params.spacing} px，长度 ${params.length[0]}–${params.length[1]} px，半径 ${params.radius} px。下面是 ${win.vw}×${win.vh} px 的 100% 预览，开在笔画所在处——拖动可移到画面任何地方，双击回到笔画处；写入的是带配方的笔触图层。`
        : '这个区域里没有顺得起来的方向——调低「更多参数」里的一致度，或加大平均半径。';
    } catch (e) {
      if (my !== run) return;
      reading = null;
      sheet = null;
      strip.textContent = '';
      const g = preview.getContext('2d')!;
      g.globalAlpha = 1;
      g.fillStyle = '#202020';
      g.fillRect(0, 0, preview.width, preview.height);
      say.textContent = e instanceof Error ? e.message : String(e);
    }
  };
  /** The strokes over the dimmed source at 100%, in a window that opens round
   *  where the strokes are and can be dragged anywhere in the picture — the
   *  plan itself, not the bake (the bake takes seconds). A portrait shrunk
   *  into a strip shows none of a 1 px strand; the window is a fixed size, so
   *  the dialog keeps one height whatever the picture. */
  const PW = 420;
  const PH = 170;
  const vw = Math.min(W, PW);
  const vh = Math.min(H, PH);
  preview.width = PW;
  preview.height = PH;
  // a sheet-wide rule stretches a canvas to its column: say the size out loud
  preview.style.width = `${PW}px`;
  preview.style.height = `${PH}px`;
  preview.style.touchAction = 'none';
  preview.style.cursor = 'grab';
  const atMost = (v: number, max: number): number => Math.max(0, Math.min(max, v));
  /** the window's top-left in document px */
  const view = { ox: 0, oy: 0 };
  let viewPinned = false;
  const recentre = (result: FieldStrokeResult): void => {
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    for (const s of result.plan.strokes) {
      for (let q = 0; q < s.pts.length; q += 2) {
        x0 = Math.min(x0, s.pts[q]);
        y0 = Math.min(y0, s.pts[q + 1]);
        x1 = Math.max(x1, s.pts[q]);
        y1 = Math.max(y1, s.pts[q + 1]);
      }
    }
    if (!Number.isFinite(x0)) { x0 = 0; y0 = 0; x1 = W; y1 = H; }
    view.ox = atMost((x0 + x1) / 2 - vw / 2, W - vw);
    view.oy = atMost((y0 + y1) / 2 - vh / 2, H - vh);
  };
  /** the source as one canvas, built once per plan: a drag redraws from it
   *  and never touches the pixels again */
  let sheet: HTMLCanvasElement | null = null;
  const toSheet = (source: Uint8ClampedArray): HTMLCanvasElement => {
    const pic = document.createElement('canvas');
    pic.width = W;
    pic.height = H;
    pic.getContext('2d')!.putImageData(imageOf(source, W, H), 0, 0);
    return pic;
  };
  const draw = (result: FieldStrokeResult): { vw: number; vh: number } => {
    const g = preview.getContext('2d')!;
    const { ox, oy } = view;
    const dx = (PW - vw) / 2;
    const dy = (PH - vh) / 2;
    g.globalAlpha = 1;
    g.fillStyle = '#202020';
    g.fillRect(0, 0, PW, PH);
    if (sheet) {
      g.globalAlpha = 0.4;
      g.drawImage(sheet, ox, oy, vw, vh, dx, dy, vw, vh);
    }
    // off the region the source is crossed out: that is where no stroke goes
    if (result.region) {
      const off = document.createElement('canvas');
      off.width = vw;
      off.height = vh;
      const og = off.getContext('2d')!;
      const im = og.createImageData(vw, vh);
      for (let y = 0; y < vh; y++) for (let x = 0; x < vw; x++) {
        if (result.region[(oy + y) * W + ox + x] < 0.5) im.data[(y * vw + x) * 4 + 3] = 150;
      }
      og.putImageData(im, 0, 0);
      g.globalAlpha = 1;
      g.drawImage(off, dx, dy);
    }
    g.save();
    g.translate(dx - ox, dy - oy);
    g.beginPath();
    g.rect(ox, oy, vw, vh);
    g.clip();
    g.lineCap = 'round';
    g.lineJoin = 'round';
    // only the strokes that reach the window are drawn: a drag over tens of
    // thousands of them has to answer at once
    const pad = 8;
    for (const s of result.plan.strokes) {
      let inView = false;
      for (let q = 0; q < s.pts.length && !inView; q += 2) {
        inView = s.pts[q] >= ox - pad && s.pts[q] <= ox + vw + pad && s.pts[q + 1] >= oy - pad && s.pts[q + 1] <= oy + vh + pad;
      }
      if (!inView) continue;
      g.strokeStyle = rgb(s.color);
      g.globalAlpha = Math.min(1, s.opacity * 1.25);
      g.lineWidth = s.width;
      g.beginPath();
      g.moveTo(s.pts[0], s.pts[1]);
      for (let q = 2; q < s.pts.length; q += 2) g.lineTo(s.pts[q], s.pts[q + 1]);
      g.stroke();
    }
    g.restore();
    g.globalAlpha = 1;
    return { vw, vh };
  };
  // drag the window; a double-click brings it back round the strokes
  let drag: { x: number; y: number; ox: number; oy: number } | null = null;
  preview.addEventListener('pointerdown', (e) => {
    drag = { x: e.clientX, y: e.clientY, ox: view.ox, oy: view.oy };
    preview.setPointerCapture(e.pointerId);
    preview.style.cursor = 'grabbing';
  });
  preview.addEventListener('pointermove', (e) => {
    if (!drag || !reading) return;
    view.ox = atMost(drag.ox - (e.clientX - drag.x), W - vw);
    view.oy = atMost(drag.oy - (e.clientY - drag.y), H - vh);
    viewPinned = true;
    draw(reading);
  });
  const endDrag = (e: PointerEvent): void => {
    drag = null;
    preview.style.cursor = 'grab';
    if (preview.hasPointerCapture(e.pointerId)) preview.releasePointerCapture(e.pointerId);
  };
  preview.addEventListener('pointerup', endDrag);
  preview.addEventListener('pointercancel', endDrag);
  preview.addEventListener('dblclick', () => {
    if (!reading) return;
    viewPinned = false;
    recentre(reading);
    draw(reading);
  });
  sourceSel.addEventListener('change', () => { viewPinned = false; });
  regionSel.addEventListener('change', () => { viewPinned = false; });
  paletteSel.addEventListener('change', () => { void refresh(); });
  for (const el of [regionSel, bandsIn, radiusIn, spacingIn, lenMin, lenMax, widMin, widMax, opMin, opMax, hardIn, seedIn, stepIn, cohIn, taperIn, jitterIn, shiftIn, erodeIn, toneIn]) {
    el.addEventListener('change', () => void refresh());
  }
  void refresh();

  const ok = dialog.querySelector('[data-act="ok"]') as HTMLButtonElement;
  ok.addEventListener('click', () => {
    if (!reading) {
      deps.toast('笔画还没规划出来，等一下再确定', 3000);
      return;
    }
    if (reading.plan.strokes.length === 0) {
      deps.toast('没有可写的笔画——先调出预览里的笔画', 3000);
      return;
    }
    ok.disabled = true;
    ok.textContent = '写入中…';
    void (async () => {
      // let the label paint: the bake blocks the page for as long as it takes
      await new Promise((r) => setTimeout(r, 40));
      const { plan, params } = reading!;
      // the paint engine's own rasterization — the records' replay, the
      // pixels the op's `bake: 'native'` writes. Without the engine (its wasm
      // did not load) the shared brush engine stands in, and the recipe says so
      let px: Uint8ClampedArray | null = null;
      const engine = await warmV2();
      if (engine) {
        try {
          px = await replayFieldStrokes(engine, plan, W, H, (done, total) => { ok.textContent = `写入中… ${done} / ${total} 笔`; });
        } catch {
          px = null;
        }
      }
      const native = px !== null;
      if (!px) px = rasterizeFieldStrokes(plan, W, H);
      // the file is written from the rasterizer's own bytes, not through a
      // canvas: a canvas stores pixels premultiplied and does not give back
      // the RGB under a low alpha (a stroke's soft edge), so the file would
      // differ from the op's wherever a stroke fades out
      const pngBytes = await encodeRgbaPng(px, W, H);
      const dataUrl = await new Promise<string>((done, fail) => {
        const reader = new FileReader();
        reader.onload = () => done(String(reader.result));
        reader.onerror = () => fail(reader.error ?? new Error('the PNG could not be read back'));
        reader.readAsDataURL(new Blob([pngBytes as unknown as BlobPart], { type: 'image/png' }));
      });
      const id = shortId('strokes');
      const rel = `images/${id}.png`;
      await doc.backendWriteImage(rel, dataUrl);
      doc.attachAsset(rel, dataUrl);
      const { seed, ...resolved } = params;
      const regionAsk = regionSel.value;
      const [channel, regionId] = regionAsk.startsWith('mask:') || regionAsk.startsWith('alpha:') ? regionAsk.split(':') : [];
      const made: Layer = {
        id, name: nameIn.value.trim() || '笔触', kind: 'image', imageFile: rel,
        recipe: {
          op: 'fieldStrokes', by: 'owner', at: Date.now(), seed,
          params: {
            ...resolved, source: sourceSel.value, bake: native ? 'native' : true,
            ...(regionId ? { mask: { layer: regionId, channel } } : {}),
            palette: { ...(paletteSel.value ? { from: paletteSel.value } : {}), bands: Math.max(2, Math.min(12, Math.round(n(bandsIn)))), stops: plan.stops.map((s) => ({ level: s.level, color: s.color })) },
          },
        },
      };
      doc.withUndo('顺着场铺笔触', (mm) => {
        const at = mm.layers.findIndex((l) => l.id === sourceSel.value);
        mm.layers.splice(at < 0 ? mm.layers.length : at + 1, 0, made);
      });
      close();
      deps.toast(native
        ? `已写入 ${plan.strokes.length} 笔「${made.name}」`
        : `已写入 ${plan.strokes.length} 笔「${made.name}」（绘画引擎未加载，经共享笔刷引擎栅格化——与 op 的 bake: "native" 不是同一套像素）`, native ? 4000 : 9000);
    })().catch((e: unknown) => {
      ok.disabled = false;
      ok.textContent = '确定';
      deps.toast(`顺着场铺笔触失败：${e instanceof Error ? e.message : String(e)}`, 8000);
    });
  });
}
