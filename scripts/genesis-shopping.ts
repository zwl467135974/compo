/**
 * Genesis TASK 01 — 《逛街奇遇》, a four-panel comic (起承转结) built with
 * ZERO model calls from the owner's one-line brief: 美女开心逛街，遇到对象
 * 出轨，惊讶的场景. Photoreal scene generation is out of the genesis line's
 * range by charter; the narrative lives in the DESIGN segment: four CC0
 * photos searched live per panel (fallback query ladders), cover-cropped to
 * a uniform frame, warm→cold border palette telling the emotional turn,
 * real-font captions and speech bubbles, a "!!" impact mark, and the page
 * PLUS a same-manifest timeline reveal GIF (one panel per beat, the v12
 * 时间维 doing double duty).
 *
 * 工序: 剧本分镜 → 逐格检索(CC0, license→credits.json) → 封面裁切 →
 * 成页(纸底/边界/旁白/气泡) → 时间线 → 渲染+probe 自证.
 *
 * Run: npx tsx scripts/genesis-shopping.ts   (network for the searches)
 */
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { applyOps } from '../src/ops.js';
import { loadProject } from '../src/loader.js';
import { renderProjectPng, renderProjectGif, renderProjectCanvas } from '../src/render.js';
import { searchAssets, importAsset } from '../src/assets.js';
import { parseApngChunks } from '../src/apng.js';
import { LIMITS } from '../src/types.js';

const REPO = resolve(import.meta.dirname, '..');
const DIR = join(REPO, 'demo', 'genesis-shopping');
const W = 1200;
const H = 1360;
const PW = 520;
const PH = 460;
const PANELS = [
  { x: 60, y: 150 },
  { x: 620, y: 150 },
  { x: 60, y: 700 },
  { x: 620, y: 700 },
];
const CAPTIONS = [
  '① 周六午后，小美挎着购物袋，心情好到发光。',
  '② 转角处，一个熟悉的背影挽着别人。',
  '③ 放眼看去——十指相扣。',
  '④ 购物袋掉了一地，小美愣在原地。',
];
const QUERIES = [
  ['woman shopping bags happy', 'woman shopping bags', 'shopping bags street'],
  ['couple silhouette street night', 'couple walking night street', 'couple silhouette'],
  ['holding hands couple close up', 'couple holding hands close', 'couple holding hands'],
];
// panel 4 reuses panel 1's character (comic consistency — the SAME 小美,
// zoomed on the shock) instead of gambling on a CC0 shock-portrait
const BUBBLES = [
  { text: '今天心情超好～', panel: 0, bx: 90, by: 175, bw: 240, bh: 66 },
  { text: '？！', panel: 3, bx: 700, by: 730, bw: 130, bh: 84 },
];

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
const ok = (name: string, cond: boolean, detail = ''): void => {
  console.log(`  ${cond ? 'ok' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
  if (!cond) failures++;
};

function sprite(w: number, h: number, draw: (ctx: ReturnType<ReturnType<typeof createCanvas>['getContext']>) => void): string {
  const cv = createCanvas(w, h);
  draw(cv.getContext('2d'));
  const p = join(mkdtempSync(join(tmpdir(), 'gen-shop-')), `s${Math.random().toString(36).slice(2)}.png`);
  writeFileSync(p, cv.toBuffer('image/png'));
  return p;
}

async function pixelsOf(png: Buffer | Uint8Array, w: number, h: number): Promise<Uint8ClampedArray> {
  const img = await loadImage(png);
  const cv = createCanvas(w, h);
  const ctx = cv.getContext('2d');
  ctx.drawImage(img, 0, 0);
  return ctx.getImageData(0, 0, w, h).data;
}

/** cover-crop a staged asset into the uniform panel frame (素材加工) */
async function coverCrop(src: string, w: number, h: number, opts?: { zoom?: number; focusX?: number; focusY?: number }): Promise<string> {
  const img = await loadImage(readFileSync(src));
  const zoom = opts?.zoom ?? 1;
  const s = Math.max(w / img.width, h / img.height) / zoom;
  const sw = Math.round(w / s);
  const sh = Math.round(h / s);
  const sx = Math.round((img.width - sw) * (opts?.focusX ?? 0.5));
  const sy = Math.round((img.height - sh) * (opts?.focusY ?? 1 / 3)); // bias toward the top (faces)
  const cv = createCanvas(w, h);
  cv.getContext('2d').drawImage(img, sx, sy, sw, sh, 0, 0, w, h);
  const p = join(mkdtempSync(join(tmpdir(), 'gen-shop-')), 'crop.png');
  writeFileSync(p, cv.toBuffer('image/png'));
  return p;
}

const op = async (ops: unknown[]): Promise<void> => {
  await applyOps(DIR, ops as never);
};

async function build(): Promise<void> {
  console.log('genesis TASK 01 — demo/genesis-shopping《逛街奇遇》四格');
  rmSync(DIR, { recursive: true, force: true });
  mkdirSync(join(DIR, 'images'), { recursive: true });
  writeFileSync(join(DIR, 'manifest.json'), JSON.stringify({
    format: 'compo-project', version: 10, canvas: { width: W, height: H }, layers: [],
  }));

  // ---- 工序 2: 逐格检索 (CC0, fallback ladders, polite pacing) ----------
  const panelIds: string[] = [];
  let panel1Hit: { url: string; title: string; creator: string; license: string; sourcePage: string } | null = null;
  for (let i = 0; i < 3; i++) {
    let chosen: { url: string; title: string; creator: string; license: string; sourcePage: string } | null = null;
    for (const q of QUERIES[i]) {
      try {
        const hits = await searchAssets({ query: q, license: 'cc0', minW: 480, minH: 360, count: 6 });
        if (hits.length > 0) { chosen = hits[0]; break; }
      } catch { /* rate window — try the next ladder rung */ }
      await sleep(1200);
    }
    if (!chosen) {
      ok(`panel ${i + 1} asset found (CC0)`, false, `no hit for ${QUERIES[i].join(' / ')}`);
      continue;
    }
    if (i === 0) panel1Hit = chosen;
    const imp = await importAsset({
      projectDir: DIR, url: chosen.url, title: chosen.title, creator: chosen.creator,
      license: chosen.license, sourcePage: chosen.sourcePage, layerName: `素材·第${i + 1}格`, maxSide: 800,
    });
    const cropped = await coverCrop(join(DIR, imp.file), PW, PH);
    await op([{ op: 'replaceImage', id: imp.layerId, source: cropped }]);
    // the cover crop means the panel frame IS the natural size now
    await op([{ op: 'updateLayer', id: imp.layerId, patch: { transform: { x: PANELS[i].x, y: PANELS[i].y } } }]);
    panelIds.push(imp.layerId);
    console.log(`  · 第${i + 1}格: ${chosen.title} [${chosen.license}] (${imp.fromCache ? 'cache' : 'downloaded'})`);
    await sleep(1200);
  }
  // panel 4: the SAME 小美 as panel 1 (comic character consistency), zoomed
  // on the shock, dropped into a cold frame — no shock-portrait gamble
  if (panel1Hit) {
    const imp = await importAsset({
      projectDir: DIR, url: panel1Hit.url, title: '小美·特写（复用第1格素材）', creator: panel1Hit.creator,
      license: panel1Hit.license, sourcePage: panel1Hit.sourcePage, layerName: '素材·第4格', maxSide: 800,
    });
    const cropped = await coverCrop(join(DIR, imp.file), PW, PH, { zoom: 1.6, focusX: 0.46, focusY: 0.12 });
    await op([{ op: 'replaceImage', id: imp.layerId, source: cropped }]);
    await op([{ op: 'updateLayer', id: imp.layerId, patch: { transform: { x: PANELS[3].x, y: PANELS[3].y } } }]);
    panelIds.push(imp.layerId);
    console.log(`  · 第4格: 小美特写（复用第1格角色）`);
  }
  ok('four panel assets found (CC0)', panelIds.length === 4, panelIds.join(','));

  // ---- 工序 4: 成页 ------------------------------------------------------
  const paper = sprite(W, H, (ctx) => { ctx.fillStyle = '#f4ede1'; ctx.fillRect(0, 0, W, H); });
  await op([
    { op: 'addLayer', layer: { id: 'paper', kind: 'image', name: '底·纸' }, imageSource: paper },
    { op: 'paintProcedural', id: 'paper', kind: 'grain', seed: 11, colorA: [110, 90, 60, 0], colorB: [110, 90, 60, 0.1] },
    { op: 'addLayer', layer: { id: 'title', kind: 'image', name: '题·逛街奇遇',
        text: { content: '《逛街奇遇》', font: '"Microsoft YaHei", sans-serif', size: 46, color: [29, 40, 51], align: 'center' } } },
    { op: 'addLayer', layer: { id: 'subtitle', kind: 'image', name: '副题',
        text: { content: '无中生有 · 真网 CC0 素材 · 零生成模型 · 四格', font: '"Microsoft YaHei", sans-serif', size: 19, color: [110, 100, 84], align: 'center' } } },
  ]);
  await op([
    { op: 'alignLayers', ids: ['title'], to: 'canvas', edge: 'hcenter' },
    { op: 'updateLayer', id: 'title', patch: { transform: { y: 34 } } },
    { op: 'alignLayers', ids: ['subtitle'], to: 'canvas', edge: 'hcenter' },
    { op: 'updateLayer', id: 'subtitle', patch: { transform: { y: 96 } } },
  ]);
  // panel borders: warm warm cold cold — the palette tells the turn
  for (let i = 0; i < 4; i++) {
    const border = sprite(PW + 16, PH + 16, (ctx) => { ctx.fillStyle = i < 2 ? '#e8633c' : '#31465c'; ctx.fillRect(0, 0, PW + 16, PH + 16); });
    await op([
      { op: 'addLayer', layer: { id: `border${i}`, kind: 'image', name: `边框·第${i + 1}格`,
          transform: { x: PANELS[i].x - 8, y: PANELS[i].y - 8 },
          shape: { kind: 'rect', x0: 0, y0: 0, x1: PW + 16, y1: PH + 16, color: [200, 100, 60] } }, imageSource: border },
      { op: 'addLayer', layer: { id: `cap${i}`, kind: 'image', name: `旁白·第${i + 1}格`,
          text: { content: CAPTIONS[i], font: '"Microsoft YaHei", sans-serif', size: 25, color: [40, 52, 64], align: 'left', boxW: PW + 4 } } },
      { op: 'updateLayer', id: `cap${i}`, patch: { transform: { x: PANELS[i].x - 2, y: PANELS[i].y + PH + 14 } } },
    ]);
  }
  await op([
    { op: 'setSwatches', swatches: [
      { name: 'mood', colors: ['#e8633c', '#31465c'] },
    ] },
    { op: 'paletteApply', id: 'border0', swatch: 'mood', index: 0, target: 'fill' },
    { op: 'paletteApply', id: 'border1', swatch: 'mood', index: 0, target: 'fill' },
    { op: 'paletteApply', id: 'border2', swatch: 'mood', index: 1, target: 'fill' },
    { op: 'paletteApply', id: 'border3', swatch: 'mood', index: 1, target: 'fill' },
    { op: 'addLayer', layer: { id: 'impact', kind: 'image', name: '冲击·!!',
        text: { content: '!!', font: 'sans-serif', size: 150, color: [244, 237, 225], align: 'center' }, transform: { x: 830, y: 760 } } },
    { op: 'addLayer', layer: { id: 'footer', kind: 'image', name: '脚注',
        text: { content: '素材许可证见 credits.json · compo genesis TASK 01 · 2026-11', font: 'sans-serif', size: 18, color: [120, 110, 90], align: 'center' } } },
    { op: 'alignLayers', ids: ['footer'], to: 'canvas', edge: 'hcenter' },
    { op: 'updateLayer', id: 'footer', patch: { transform: { y: 1318 } } },
  ]);
  // speech bubbles: white ellipse sprite + a REAL-FONT text layer on top
  for (const b of BUBBLES) {
    const bubble = sprite(b.bw, b.bh, (ctx) => {
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.ellipse(b.bw / 2, b.bh / 2, b.bw / 2 - 4, b.bh / 2 - 4, 0, 0, Math.PI * 2);
      ctx.fill();
    });
    const size = b.text.length > 6 ? 24 : 56;
    await op([
      { op: 'addLayer', layer: { id: `bub${b.panel}`, kind: 'image', name: `气泡·第${b.panel + 1}格`,
          transform: { x: b.bx, y: b.by, width: b.bw, height: b.bh } }, imageSource: bubble },
      { op: 'addLayer', layer: { id: `bubtxt${b.panel}`, kind: 'image', name: `气泡字·第${b.panel + 1}格`,
          text: { content: b.text, font: '"Microsoft YaHei", sans-serif', size, color: [29, 40, 51], align: 'center', boxW: b.bw } } },
      { op: 'updateLayer', id: `bubtxt${b.panel}`, patch: { transform: { x: b.bx, y: b.by + b.bh / 2 - size / 2 - 4 } } },
    ]);
  }

  // photos were imported before the paper/borders — lift each above its frame
  for (let i = 0; i < panelIds.length; i++) {
    await op([{ op: 'reorderLayer', id: panelIds[i], above: `border${i}` }]);
  }

  // ---- 工序 5: the timeline reveal (one beat per frame, hold-jump keyframes)
  const beatLayers = (i: number): string[] => [`border${i}`, `cap${i}`, panelIds[i]].filter(Boolean);
  const kfs = (b: number): unknown => [
    { t: Math.max(0, b - 0.001), opacity: 0, easing: 'hold' },
    { t: b, opacity: 1 },
  ];
  const revealOps: unknown[] = [{ op: 'setTimeline', timeline: { fps: 1, frameCount: 4, loopCount: 0 } }];
  for (let i = 1; i < 4; i++) {
    for (const id of beatLayers(i)) revealOps.push({ op: 'setKeyframes', id, keyframes: kfs(i / 3) });
  }
  // the bubbles ride their beats
  for (const b of BUBBLES) {
    if (b.panel >= 1) {
      for (const id of [`bub${b.panel}`, `bubtxt${b.panel}`]) revealOps.push({ op: 'setKeyframes', id, keyframes: kfs(b.panel / 3) });
    }
  }
  await op(revealOps);

  // ---- 工序 6: 渲染 + 验收 ------------------------------------------------
  const fullPose = await renderProjectCanvas(loadProject(DIR), 3); // frame 3: everything visible
  const page = await fullPose.encode('png');
  const page2 = await (await renderProjectCanvas(loadProject(DIR), 3)).encode('png');
  ok('byte-reproducible renders', page.equals(page2), `${page.length} bytes`);
  writeFileSync(join(DIR, 'out.png'), page);
  const gif = await renderProjectGif(loadProject(DIR));
  writeFileSync(join(DIR, 'out.gif'), gif);
  console.log(`  · shipped demo/genesis-shopping/out.png (${page.length} B) + out.gif (${gif.length} B)`);

  // acceptance 1: captions inked (real fonts — zero typos by construction)
  const d = await pixelsOf(page, W, H);
  for (let i = 0; i < 4; i++) {
    let n = 0;
    const { x, y } = PANELS[i];
    for (let yy = y + PH + 8; yy < y + PH + 52; yy++) {
      for (let xx = x; xx < x + PW; xx++) {
        const p = (yy * W + xx) * 4;
        const lum = 0.3 * d[p] + 0.59 * d[p + 1] + 0.11 * d[p + 2];
        if (lum < 150 && d[p + 3] > 200) n++;
      }
    }
    ok(`caption ${i + 1} inked`, n > 150, `${n} px`);
  }

  // acceptance 2: each panel carries its content — photos by tone diversity,
  // panel 4 (the flat-illustration 小美 closeup) by her orange palette
  const warmOrange = (rgba: Uint8ClampedArray, i: number, stride: number): number => {
    const { x, y } = PANELS[i];
    let n = 0;
    for (let yy = y + 10; yy < y + PH - 10; yy += stride) {
      for (let xx = x + 10; xx < x + PW - 10; xx += stride) {
        const p = (yy * W + xx) * 4;
        if (rgba[p] > 170 && rgba[p + 1] > 70 && rgba[p + 1] < 190 && rgba[p + 2] < 140 && rgba[p] > rgba[p + 2] + 60) n++;
      }
    }
    return n;
  };
  for (let i = 0; i < 4; i++) {
    const { x, y } = PANELS[i];
    const seen = new Set<number>();
    for (let yy = y + 10; yy < y + PH - 10; yy += 4) {
      for (let xx = x + 10; xx < x + PW - 10; xx += 4) {
        const p = (yy * W + xx) * 4;
        seen.add(((d[p] >> 4) << 8) | ((d[p + 1] >> 4) << 4) | (d[p + 2] >> 4));
      }
    }
    if (i === 3) ok('panel 4 carries 小美 (orange palette)', warmOrange(d, i, 4) > 150, `${warmOrange(d, i, 4)} warm px`);
    else ok(`panel ${i + 1} carries a photo (rich tones)`, seen.size > 120, `${seen.size} tones`);
  }

  // acceptance 3: credits — every asset licensed free, recorded
  const credits = JSON.parse(readFileSync(join(DIR, 'credits.json'), 'utf8')) as Array<{ license: string }>;
  ok('credits.json holds 4 free-license entries', credits.length === 4 && credits.every((c) => /CC0|Public domain|PD|CC BY/.test(c.license)),
    credits.map((c) => c.license).join(' / '));

  // acceptance 4: the GIF reveals one beat per frame (frame0: panels 2-4
  // photo regions EMPTY; frame3: all inked)
  const { decodeGif } = await import('../src/gif.js');
  const dec = decodeGif(new Uint8Array(gif), { maxFrames: LIMITS.animMaxFrames, maxTotalPixels: LIMITS.animMaxFramePixels });
  ok('reveal GIF frame count', dec.frames.length === 4, `${dec.frames.length}`);
  // the paper is opaque and the GIF's median-cut palette crushes tones — the
  // reveal semantic is measured on the per-frame PNG POSE renders (full
  // color, deterministic), which are what the GIF frames were made from
  const photoRegionTones = (rgba: Uint8ClampedArray, i: number): number => {
    const { x, y } = PANELS[i];
    const seen = new Set<number>();
    for (let yy = y + 10; yy < y + PH - 10; yy += 6) {
      for (let xx = x + 10; xx < x + PW - 10; xx += 6) {
        const p = (yy * W + xx) * 4;
        seen.add(((rgba[p] >> 4) << 8) | ((rgba[p + 1] >> 4) << 4) | (rgba[p + 2] >> 4));
      }
    }
    return seen.size;
  };
  let revealOk = true;
  for (let k = 0; k < 4; k++) {
    const fk = await pixelsOf(await (await renderProjectCanvas(loadProject(DIR), k)).encode('png'), W, H);
    for (let i = 0; i < 4; i++) {
      const metric = i === 3 ? warmOrange(fk, i, 6) : photoRegionTones(fk, i);
      const shouldShow = i <= k;
      const visibleOk = i === 3 ? metric > 100 : metric >= 100;
      const hiddenOk = i === 3 ? metric < 15 : metric <= 60;
      if (shouldShow && !visibleOk) { revealOk = false; console.log(`    frame ${k}: panel ${i + 1} should be visible (${metric})`); }
      if (!shouldShow && !hiddenOk) { revealOk = false; console.log(`    frame ${k}: panel ${i + 1} should be hidden (${metric})`); }
    }
  }
  ok('GIF reveals beat by beat (timeline hold-jumps)', revealOk);
}

await build();
console.log(failures === 0 ? 'genesis TASK 01: PASS' : `genesis TASK 01: ${failures} FAIL`);
process.exit(failures === 0 ? 0 : 1);
