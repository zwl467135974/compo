/**
 * Genesis pilots — the two launch-validation cases from docs/genesis.zh-CN.md,
 * built end-to-end with ZERO model calls and verified by the charter's
 * acceptance criteria.
 *
 * Pilot 1 — demo/genesis-poster (中文文字密集海报): a live CC0 web asset
 * (searched through the Openverse pipeline, license traveling in
 * credits.json) → u2net matte → procedural paper/wash background →
 * swatch-stamped accents → real-font CJK type stack aligned through
 * alignLayers. Acceptance: text inked where probed, byte-reproducible
 * renders, and a single-layer paint re-renders with zero disturbance
 * outside that layer's frame.
 *
 * Pilot 2 — demo/genesis-sticker (动效贴纸): the v12 timeline drives a
 * bounce/squash ball (eased y + width/height squash), a pulsing sparkle,
 * a path-rider on a cubic DocPath and a pop-in label. Exports GIF + APNG.
 * Acceptance: 12 frames whose poses match the evaluator, byte-deterministic
 * re-renders, and editing ONE layer's keyframes re-renders every OTHER
 * layer's pixels identically in ALL frames — no drift, no regeneration.
 *
 * Run: npx tsx scripts/genesis-pilots.ts [1|2]   (network needed for the
 * asset search; everything else is local)
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { applyOps } from '../src/ops.js';
import { loadProject } from '../src/loader.js';
import { renderProjectPng, renderProjectGif, renderProjectApng } from '../src/render.js';
import { searchAssets, importAsset } from '../src/assets.js';
import { mlSubjectMatte, layerPngBytes } from '../src/ml-matte.js';
import { applyTimelineFrame, pathSamplerOf } from '../src/timeline.js';
import { decodeGif } from '../src/gif.js';
import { LIMITS } from '../src/types.js';
import { parseApngChunks } from '../src/apng.js';
import { inflateSync } from 'node:zlib';

const REPO = resolve(import.meta.dirname, '..');
type Ctx = ReturnType<ReturnType<typeof createCanvas>['getContext']>;
let failures = 0;
const ok = (name: string, cond: boolean, detail = ''): void => {
  console.log(`  ${cond ? 'ok' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
  if (!cond) failures++;
};

function sprite(w: number, h: number, draw: (ctx: Ctx) => void): string {
  const cv = createCanvas(w, h);
  draw(cv.getContext('2d'));
  const p = join(mkdtempSync(join(tmpdir(), 'gen-spr-')), 's.png');
  writeFileSync(p, cv.toBuffer('image/png'));
  return p;
}

/** decodeGif returns RAW delta frames (transparent = unchanged) — the
 * animation view composites dispose-none/source-over per frame. */
function compositeGifFrames(dec: { frames: Array<{ rgba: Uint8ClampedArray }> }): Uint8ClampedArray[] {
  const out: Uint8ClampedArray[] = [];
  let comp = new Uint8ClampedArray(dec.frames[0].rgba.length);
  for (const f of dec.frames) {
    for (let i = 0; i < f.rgba.length; i += 4) {
      if (f.rgba[i + 3] > 0) {
        comp[i] = f.rgba[i];
        comp[i + 1] = f.rgba[i + 1];
        comp[i + 2] = f.rgba[i + 2];
        comp[i + 3] = 255;
      }
    }
    out.push(comp.slice());
  }
  return out;
}

/** Full-color APNG frame decode — the container is ours (filter 0 rows,
 *  full-replace frames), so inflate + de-row gives each frame's RGBA. */
function apngFrames(bytes: Buffer): { w: number; h: number; frames: Uint8ClampedArray[] } {
  const chunks = parseApngChunks(new Uint8Array(bytes));
  const ihdr = chunks.find((c) => c.type === 'IHDR')!.data;
  const w = (ihdr[0] << 24) | (ihdr[1] << 16) | (ihdr[2] << 8) | ihdr[3];
  const h = (ihdr[4] << 24) | (ihdr[5] << 16) | (ihdr[6] << 8) | ihdr[7];
  const frames: Uint8ClampedArray[] = [];
  let pending: Uint8Array[] = [];
  const flush = (): void => {
    if (!pending.length) return;
    const raw = inflateSync(Buffer.concat(pending.map((d) => Buffer.from(d))));
    pending = [];
    const rgba = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) {
      rgba.set(raw.subarray(y * (1 + w * 4) + 1, (y + 1) * (1 + w * 4)), y * w * 4);
    }
    frames.push(rgba);
  };
  for (const c of chunks) {
    if (c.type === 'IDAT') pending.push(c.data);
    else if (c.type === 'fdAT') pending.push(c.data.subarray(4));
    else if (c.type === 'fcTL' && pending.length) flush();
  }
  flush();
  return { w, h, frames };
}

async function pixelsOf(png: Buffer | Uint8Array, w: number, h: number): Promise<Uint8ClampedArray> {
  const img = await loadImage(png);
  const cv = createCanvas(w, h);
  const ctx = cv.getContext('2d');
  ctx.drawImage(img, 0, 0);
  return ctx.getImageData(0, 0, w, h).data;
}

// ---------------------------------------------------------------- pilot 1
const POSTER = join(REPO, 'demo', 'genesis-poster');
const W = 900;
const H = 1273;

async function buildPoster(): Promise<void> {
  console.log('pilot 1 — demo/genesis-poster（中文文字密集海报）');
  rmSync(POSTER, { recursive: true, force: true });
  mkdirSync(join(POSTER, 'images'), { recursive: true });
  writeFileSync(join(POSTER, 'manifest.json'), JSON.stringify({
    format: 'compo-project', version: 10, canvas: { width: W, height: H }, layers: [],
  }));
  const op = async (ops: unknown[]): Promise<void> => {
    await applyOps(POSTER, ops as never);
  };

  // the asset leg: search the free web, license travels with the asset
  const hits = await searchAssets({ query: 'carrot isolated white background', license: 'cc0', minW: 600, minH: 400, count: 8 });
  ok('asset search returned CC0 hits', hits.length > 0, `${hits.length} hits`);
  const hit = hits[0];
  const imp = await importAsset({
    projectDir: POSTER, url: hit.url, title: hit.title, creator: hit.creator,
    license: hit.license, sourcePage: hit.sourcePage, layerName: '素材·胡萝卜', maxSide: 1000,
  });
  console.log(`  · asset: ${hit.title} [${hit.license}] ${imp.width}x${imp.height} (${imp.fromCache ? 'cache' : 'downloaded'})`);

  // the build: paper → wash → grain → accents → subject → type stack
  const paper = sprite(W, H, (ctx) => { ctx.fillStyle = '#f7f1e6'; ctx.fillRect(0, 0, W, H); });
  const band = sprite(W, 96, (ctx) => { ctx.fillStyle = '#c8451f'; ctx.fillRect(0, 0, W, 96); });
  const dot = sprite(64, 64, (ctx) => {
    ctx.fillStyle = '#3e7c4f';
    ctx.beginPath();
    ctx.arc(32, 32, 30, 0, Math.PI * 2);
    ctx.fill();
  });
  const ch = Math.round(320 * imp.height / imp.width);
  await op([
    { op: 'addLayer', layer: { id: 'paper', kind: 'image', name: '底·纸' }, imageSource: paper },
    { op: 'paintGradient', id: 'paper', type: 'linear', from: { x: 0, y: 0 }, to: { x: 0, y: H }, colors: [[247, 241, 230], [236, 224, 200]] },
    { op: 'paintProcedural', id: 'paper', kind: 'grain', seed: 2026, colorA: [120, 96, 60, 0], colorB: [120, 96, 60, 0.14] },
    { op: 'addLayer', layer: { id: 'band', kind: 'image', name: '饰·顶带', transform: { x: 0, y: 1080 }, shape: { kind: 'rect', x0: 0, y0: 0, x1: W, y1: 96, color: [200, 69, 31] } }, imageSource: band },
    { op: 'addLayer', layer: { id: 'dot', kind: 'image', name: '饰·圆点', transform: { x: 64, y: 1180 }, shape: { kind: 'ellipse', x0: 0, y0: 0, x1: 64, y1: 64, color: [62, 124, 79] } }, imageSource: dot },
    // the web asset's layer already exists (importAsset staged it) — reorder
    // above the accents and place it
    { op: 'reorderLayer', id: imp.layerId, above: 'dot' },
    { op: 'updateLayer', id: imp.layerId, patch: { transform: { x: 500, y: 950, width: 320, height: ch } } },
    // the type stack — real fonts, zero typos by construction
    { op: 'addLayer', layer: { id: 'headline', kind: 'image', name: '题·无中生有',
        text: { content: '无中生有', font: '"Microsoft YaHei", sans-serif', size: 116, color: [30, 42, 56], align: 'center' } } },
    { op: 'addLayer', layer: { id: 'sub', kind: 'image', name: '副题',
        text: { content: '零生成模型 · 网络素材 · 确定性合成', font: '"Microsoft YaHei", sans-serif', size: 34, color: [200, 69, 31], align: 'center' } } },
    { op: 'addLayer', layer: { id: 'body', kind: 'image', name: '正文',
        text: { content: 'agent 出结构与检索，网络出素材，compo 出像素。每一次改动都是参数编辑，而不是重新采样：分层可编辑，逐字节可复现，probe 可自证，边际成本为零。素材来自开放许可的公共网络，许可证随素材记录在 credits.json；背景与质感由引擎的程序化 op 现场生成。', font: '"Microsoft YaHei", sans-serif', size: 27, color: [58, 70, 84], align: 'left', boxW: 640 } } },
    { op: 'addLayer', layer: { id: 'footer', kind: 'image', name: '脚注',
        text: { content: 'PILOT 01 · GENESIS · compo docs/genesis · 2026-11', font: 'sans-serif', size: 20, color: [120, 110, 90], align: 'center' } } },
    { op: 'setSwatches', swatches: [
      { name: 'brand', colors: ['#c8451f', '#1e2a38', '#3e7c4f', '#f7f1e6'] },
    ] },
    { op: 'paletteApply', id: 'band', swatch: 'brand', index: 0, target: 'fill' },
    { op: 'paletteApply', id: 'dot', swatch: 'brand', index: 2, target: 'fill' },
    // the layout affordance: align the type stack to the canvas
    { op: 'alignLayers', ids: ['headline'], to: 'canvas', edge: 'hcenter' },
    { op: 'updateLayer', id: 'headline', patch: { transform: { y: 190 } } },
    { op: 'alignLayers', ids: ['sub'], to: 'canvas', edge: 'hcenter' },
    { op: 'updateLayer', id: 'sub', patch: { transform: { y: 340 } } },
    { op: 'alignLayers', ids: ['body'], to: 'canvas', edge: 'hcenter' },
    // the body raster is canvas-wide (boxW wraps inside it) — give the box
    // an explicit margin instead of trusting the no-op hcenter align
    { op: 'updateLayer', id: 'body', patch: { transform: { x: 130, y: 560 } } },
    { op: 'alignLayers', ids: ['footer'], to: 'canvas', edge: 'hcenter' },
    { op: 'updateLayer', id: 'footer', patch: { transform: { y: 1238 } } },
  ]);

  // u2net matte on the web asset (bundled model; graceful when absent)
  try {
    const res = await mlSubjectMatte(layerPngBytes(POSTER, imp.file), resolve(REPO, 'models'));
    if (res) {
      const tmp = join(mkdtempSync(join(tmpdir(), 'gen-matte-')), 'm.png');
      writeFileSync(tmp, res.matte);
      await op([{ op: 'setMask', id: imp.layerId, source: tmp }]);
      rmSync(tmp, { force: true });
      console.log('  · matte: u2net subject mask installed');
    } else {
      console.log('  · matte skipped (no model)');
    }
  } catch (e) {
    console.log(`  · matte skipped (${(e as Error).message.slice(0, 60)})`);
  }

  // acceptance 1: byte-reproducible renders
  const a = await renderProjectPng(loadProject(POSTER));
  const b = await renderProjectPng(loadProject(POSTER));
  ok('byte-reproducible renders', a.equals(b), `${a.length} bytes`);

  // acceptance 2: the type stack is inked where probed
  const da = await pixelsOf(a, W, H);
  const inked = (x0: number, y0: number, x1: number, y1: number): number => {
    let n = 0;
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const i = (y * W + x) * 4;
        const lum = 0.3 * da[i] + 0.59 * da[i + 1] + 0.11 * da[i + 2];
        if (lum < 150 && da[i + 3] > 200) n++;
      }
    }
    return n;
  };
  ok('headline inked', inked(150, 185, 750, 330) > 800);
  ok('subline inked', inked(100, 335, 800, 400) > 200);
  ok('body paragraph inked (text-dense)', inked(120, 555, 780, 950) > 2500);
  ok('footer inked', inked(200, 1233, 700, 1273) > 120);

  // acceptance 3: single-layer paint → zero disturbance outside its frame
  await op([{ op: 'paintProcedural', id: 'band', kind: 'clouds', seed: 7, scale: 60, colorA: [120, 30, 10, 0.5], colorB: [255, 140, 90, 0.6] }]);
  const c = await renderProjectPng(loadProject(POSTER));
  const db = await pixelsOf(c, W, H);
  const bandLayer = JSON.parse(readFileSync(join(POSTER, 'manifest.json'), 'utf8'))
    .layers.find((l: { id: string }) => l.id === 'band');
  const bx = bandLayer.transform?.x ?? 0;
  const by = bandLayer.transform?.y ?? 0;
  const bw = bandLayer.transform?.width ?? W;
  const bh = bandLayer.transform?.height ?? 96;
  let outside = 0;
  let inside = 0;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      if (da[i] !== db[i] || da[i + 1] !== db[i + 1] || da[i + 2] !== db[i + 2]) {
        if (x >= bx && x < bx + bw && y >= by && y < by + bh) inside++;
        else outside++;
      }
    }
  }
  ok('single-layer edit: zero disturbance outside the edited frame', outside === 0 && inside > 0, `${inside} px changed inside, ${outside} outside`);

  // ship the final state
  writeFileSync(join(POSTER, 'out.png'), c);
  console.log(`  · shipped demo/genesis-poster/out.png (${c.length} bytes)`);
}

// ---------------------------------------------------------------- pilot 2
const STICKER = join(REPO, 'demo', 'genesis-sticker');
const S = 240;
const FRAMES = 12;

async function buildSticker(): Promise<void> {
  console.log('pilot 2 — demo/genesis-sticker（动效贴纸 · v12 时间线）');
  rmSync(STICKER, { recursive: true, force: true });
  mkdirSync(join(STICKER, 'images'), { recursive: true });
  writeFileSync(join(STICKER, 'manifest.json'), JSON.stringify({
    format: 'compo-project', version: 10, canvas: { width: S, height: S }, layers: [],
  }));
  const op = async (ops: unknown[]): Promise<void> => {
    await applyOps(STICKER, ops as never);
  };
  const disc = sprite(S, S, (ctx) => {
    ctx.fillStyle = '#1e2a38';
    ctx.beginPath();
    ctx.arc(120, 120, 112, 0, Math.PI * 2);
    ctx.fill();
  });
  const ball = sprite(48, 48, () => undefined); // painted by paintProcedural glow
  const spark = sprite(28, 28, (ctx) => {
    ctx.fillStyle = '#ffd24a';
    ctx.fillRect(12, 2, 4, 24);
    ctx.fillRect(2, 12, 24, 4);
  });
  const label = sprite(120, 48, (ctx) => {
    ctx.fillStyle = '#ffd24a';
    ctx.font = '38px "Microsoft YaHei", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('起飞', 60, 26);
  });
  await op([
    { op: 'addLayer', layer: { id: 'disc', kind: 'image', name: '底·圆盘' }, imageSource: disc },
    { op: 'paintProcedural', id: 'disc', kind: 'glow', cx: 120, cy: 90, scale: 150, colorA: [70, 96, 128, 0.9], colorB: [20, 30, 44, 0] },
    { op: 'addLayer', layer: { id: 'ball', kind: 'image', name: '球', transform: { x: 96, y: 36 } }, imageSource: ball },
    { op: 'paintProcedural', id: 'ball', kind: 'glow', cx: 24, cy: 24, scale: 21, colorA: [255, 170, 60, 1], colorB: [200, 80, 20, 0] },
    { op: 'paintProcedural', id: 'ball', kind: 'glow', cx: 18, cy: 16, scale: 12, colorA: [255, 240, 210, 1], colorB: [255, 170, 60, 0] },
    { op: 'addLayer', layer: { id: 'spark', kind: 'image', name: '星光', transform: { x: 182, y: 40 } }, imageSource: spark },
    { op: 'addLayer', layer: { id: 'rider', kind: 'image', name: '路径星', transform: { x: 60, y: 60, width: 16, height: 16 } }, imageSource: spark },
    { op: 'addLayer', layer: { id: 'label', kind: 'image', name: '字·起飞', transform: { x: 60, y: 20 } }, imageSource: label },
    { op: 'addPath', path: { id: 'arc', name: 'arc', subpaths: [{ op: 'combine', points: [
      { x: 30, y: 70 }, { x: 70, y: 10, h2: { x: 120, y: 0 } }, { x: 210, y: 60, h2: { x: 160, y: 4 } },
    ] }] } },
    { op: 'setTimeline', timeline: { fps: 24, frameCount: FRAMES, loopCount: 0 } },
    { op: 'setKeyframes', id: 'ball', keyframes: [
      { t: 0, y: 36 },
      { t: 0.35, y: 176, easing: 'easeIn' },
      { t: 0.42, y: 176, width: 58, height: 38, easing: 'easeOut' },
      { t: 0.5, y: 168, width: 48, height: 48, easing: 'easeOut' },
      { t: 0.65, y: 110, easing: 'easeOut' },
      { t: 0.8, y: 176, easing: 'easeIn' },
      { t: 0.86, y: 176, width: 56, height: 40, easing: 'easeOut' },
      { t: 0.95, y: 176, width: 48, height: 48, easing: 'easeOut' },
      { t: 1, y: 176 },
    ] },
    { op: 'setKeyframes', id: 'spark', keyframes: [
      { t: 0, opacity: 0 },
      { t: 0.3, opacity: 1, easing: 'easeOut' },
      { t: 0.45, opacity: 0.1, easing: 'easeIn' },
      { t: 0.6, opacity: 1, easing: 'easeOut' },
      { t: 0.85, opacity: 0, easing: 'easeIn' },
    ] },
    { op: 'setKeyframes', id: 'rider', keyframes: [
      { t: 0, along: 'arc' },
      { t: 0.55, along: 'arc', easing: 'easeInOut' },
      { t: 1, along: 'arc' },
    ] },
    { op: 'setKeyframes', id: 'label', keyframes: [
      { t: 0, width: 10, height: 4, opacity: 0 },
      { t: 0.18, width: 120, height: 48, opacity: 1, easing: 'easeOut' },
    ] },
  ]);

  // exports: GIF + APNG + the frame-0 still
  const gif = await renderProjectGif(loadProject(STICKER));
  writeFileSync(join(STICKER, 'out.gif'), gif);
  const apng = await renderProjectApng(loadProject(STICKER));
  writeFileSync(join(STICKER, 'out.apng'), apng);
  writeFileSync(join(STICKER, 'out.png'), await renderProjectPng(loadProject(STICKER)));

  // acceptance 1: 12 frames, the ball sits at the evaluator's pose each
  // frame — verified on the APNG's full-color frames (the GIF's median-cut
  // palette + 1-bit transparency is a lossy VIEW of these pixels)
  const dec = decodeGif(new Uint8Array(gif), { maxFrames: LIMITS.animMaxFrames, maxTotalPixels: LIMITS.animMaxFramePixels });
  ok('GIF frame count', dec.frames.length === FRAMES, `${dec.frames.length}`);
  const af = apngFrames(apng);
  ok('APNG frame count', af.frames.length === FRAMES, `${af.frames.length}`);
  const m = loadProject(STICKER).manifest;
  const sampler = pathSamplerOf(m.paths);
  let posesMatch = true;
  for (let k = 0; k < FRAMES; k++) {
    applyTimelineFrame(m, k, sampler);
    const ball = m.layers.find((l: { id: string }) => l.id === 'ball');
    const cy = Math.round(((ball?.transform?.y ?? 36) as number) + 24);
    const i = (cy * S + 120) * 4;
    const d = af.frames[k];
    if (!(d[i + 3] > 200 && d[i] > 140 && d[i] > d[i + 2])) {
      posesMatch = false;
      console.log(`    frame ${k}: ball pose center (120,${cy}) not inked — got rgba ${d[i]},${d[i + 1]},${d[i + 2]},${d[i + 3]}`);
    }
  }
  ok('every frame\'s ball sits at the evaluator\'s pose', posesMatch);

  // acceptance 2: byte-deterministic re-render
  const gif2 = await renderProjectGif(loadProject(STICKER));
  ok('GIF re-render byte-identical (zero drift)', gif.equals(gif2), `${gif.length} bytes`);
  const apng2 = await renderProjectApng(loadProject(STICKER));
  ok('APNG re-render byte-identical', apng.equals(apng2), `${apng.length} bytes`);

  // acceptance 3: edit ONE layer's keyframes → every OTHER pixel identical in
  // ALL frames; only the sparkle box may change (APNG full frames — exact)
  await op([{ op: 'setKeyframes', id: 'spark', keyframes: [
    { t: 0, opacity: 0 },
    { t: 0.2, opacity: 0.95, easing: 'easeOut' },
    { t: 0.5, opacity: 0.05, easing: 'easeIn' },
    { t: 0.75, opacity: 1, easing: 'easeOut' },
    { t: 0.9, opacity: 0, easing: 'easeIn' },
  ] }]);
  const gif3 = await renderProjectGif(loadProject(STICKER));
  const dec3 = decodeGif(new Uint8Array(gif3), { maxFrames: LIMITS.animMaxFrames, maxTotalPixels: LIMITS.animMaxFramePixels });
  ok('keyframe edit: GIF frame count stable', dec3.frames.length === FRAMES, `${dec3.frames.length}`);
  const apng3 = await renderProjectApng(loadProject(STICKER));
  const comp = af.frames;
  const comp3 = apngFrames(apng3).frames;
  const SPARK = { x0: 176, y0: 34, x1: 216, y1: 74 };
  let othersStable = true;
  let sparkChanged = false;
  for (let k = 0; k < FRAMES; k++) {
    const fa = comp[k];
    const fb = comp3[k];
    for (let y = 0; y < S; y++) {
      for (let x = 0; x < S; x++) {
        const inSpark = x >= SPARK.x0 && x < SPARK.x1 && y >= SPARK.y0 && y < SPARK.y1;
        const i = (y * S + x) * 4;
        const differs = fa[i] !== fb[i] || fa[i + 1] !== fb[i + 1] || fa[i + 2] !== fb[i + 2] || fa[i + 3] !== fb[i + 3];
        if (differs && !inSpark) othersStable = false;
        if (differs && inSpark) sparkChanged = true;
      }
    }
  }
  ok('keyframe edit: all OTHER pixels identical in all frames', othersStable);
  ok('keyframe edit: the edited layer actually changed', sparkChanged);
}

// ---------------------------------------------------------------- run
const only = process.argv[2];
if (only !== '2') await buildPoster();
if (only !== '1') await buildSticker();
console.log(failures === 0 ? 'genesis pilots: PASS' : `genesis pilots: ${failures} FAIL`);
process.exit(failures === 0 ? 0 : 1);
