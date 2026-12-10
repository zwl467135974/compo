/**
 * The README's pictures that code can make. Every input is a photo registered
 * under a corpus task's materials (Pexels, Unsplash) or a deliverable a corpus
 * task recorded; nothing here is drawn by hand:
 *
 *   - the retouch document the editor screenshots show — a real portrait with
 *     a non-destructive stack written as ONE ops batch (frequency separation,
 *     an even-out that reaches the low layer only, dodge & burn, a grade), and
 *     its render for the before/after pair;
 *   - the before/after sheets (retouch, cut-outs, ID photo);
 *   - the painted portrait: the recorded batch (a task card's) run on the
 *     current engine from the card's clean project — the photo and the
 *     painting side by side, then one square of document pixels from each.
 *     Its photo is the one input no corpus materials list registers; it is
 *     shown with the owner's leave (2026-12-10);
 *   - the wall of campaign work (covers, key visuals, listing images, an
 *     app-store shot, an album spread — each a corpus deliverable);
 *   - the agent-loop GIFs: a real photo turned into a key visual step by step
 *     through the ops API, every frame a real render, the terminal drawn above
 *     it — one per README language (the copy and the notes differ).
 *
 * The editor screenshots (docs/assets/readme/app-*.png) are taken in the dev
 * editor with the retouch document open and are not made here.
 *
 * Run from the repo root:
 *   npx tsx scripts/make-readme-gallery.ts                    (everything)
 *   npx tsx scripts/make-readme-gallery.ts gif | sheets | portrait | wall
 *   npx tsx scripts/make-readme-gallery.ts showcase <dir>     (the document, to open it)
 * DEMO_FRAMES=<dir> also dumps the GIF frames as PNGs.
 */
import { createCanvas, loadImage, type Canvas, type Image as NapiImage } from '@napi-rs/canvas';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyOps, type Op } from '../src/ops.js';
import { loadProject } from '../src/loader.js';
import { renderProjectPng } from '../src/render.js';
import { probeProject } from '../src/probe.js';
import { encodeGif } from '../src/gif.js';
import { paintedPortraitOps, type PaintedPortraitParams } from '../src/painted-portrait.js';

const OUT = 'docs/assets/readme';
const [what = 'all', ...rest] = process.argv.slice(2);
const want = (name: string): boolean => what === 'all' || what === name;
mkdirSync(OUT, { recursive: true });

const PORTRAIT = 'corpus/portrait-highend/materials/raw/portrait-freckles.jpg';
const COFFEE = 'corpus/ops-visual/materials/raw/raw-kv-coffee.jpg';
/** the task card of the painted portrait: its photo, its line art and the batch's recorded params */
const PAINTED = 'cases/task-corpus/portrait-painted-001';
const PAINTED_PHOTO = `${PAINTED}/materials/portrait-base.png`;
/** the detail pair's square, in document pixels: the brows, the eyes, the lips */
const PAINTED_DETAIL = { x: 520, y: 390, size: 430 };
/** a deliverable a corpus task recorded */
const run = (dir: string, date: string, file = 'deliverable.jpg'): string => join(dir, 'runs', date, file);

type Img = NapiImage & { width: number; height: number };
const read = async (file: string): Promise<Img> => (await loadImage(readFileSync(file))) as Img;
const fromPng = async (png: Buffer): Promise<Img> => (await loadImage(png)) as Img;
/** a picture from a file or from bytes the engine just rendered */
const load = async (src: string | Buffer): Promise<Img> => (await loadImage(Buffer.isBuffer(src) ? src : readFileSync(src))) as Img;
/** the ops are written as plain literals; the engine checks each one */
const batch = (ops: Record<string, unknown>[]): Op[] => ops as unknown as Op[];

/** A new project in `dir` (what `compo new` writes) on a `canvas` — the
 *  photo's own size by default — with the photo alone on it when `withPhoto`. */
async function newProject(dir: string, photo: string, name: string, withPhoto = true, canvas?: { W: number; H: number }): Promise<{ W: number; H: number }> {
  mkdirSync(join(dir, 'images'), { recursive: true });
  const img = await read(photo);
  const W = canvas?.W ?? img.width, H = canvas?.H ?? img.height;
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({
    format: 'compo-project', version: 30, canvas: { width: W, height: H },
    layers: withPhoto ? [{ id: 'photo', name, kind: 'image', imageFile: 'images/photo-base.jpg', madeBy: 'agent' }] : [],
  }) + '\n');
  if (withPhoto) copyFileSync(photo, join(dir, 'images', 'photo-base.jpg'));
  return { W, H };
}

// ---- the retouch document ---------------------------------------------------
const ellipse = (cx: number, cy: number, w: number, h: number, color = '#ffffff') =>
  ({ shape: 'ellipse' as const, x: cx - w / 2, y: cy - h / 2, width: w, height: h, color });
const adj = (id: string, name: string, adjustment: Record<string, unknown>, extra: Record<string, unknown> = {}): Record<string, unknown> =>
  ({ id, name, kind: 'adjustment', adjustment, madeBy: 'agent', ...extra });
const group = (id: string, name: string): Record<string, unknown> => ({ id, name, kind: 'image', isGroup: true, madeBy: 'agent' });

/** The stack, bottom to top. `above` is used once: the even-out has to sit
 *  BETWEEN the low and the high the split makes; everything after appends. */
function retouchOps(): Op[] {
  return batch([
    // frequency separation: the photo splits into its low (colour and light)
    // and its high (texture); the pair rebuilds the original to ±1/255
    { op: 'frequencySeparate', id: 'photo', radius: 10 },
    { op: 'updateLayer', id: 'photo', patch: { name: '肤色 · 低频（色与光）' } },
    { op: 'updateLayer', id: 'photo-high', patch: { name: '质感 · 高频（纹理保留）' } },
    // the even-out smooths the LOW only, so the texture above it survives
    { op: 'addLayer', layer: adj('even', '肤色均匀', { type: 'gaussian-blur', radius: 16 }, { opacity: 0.6 }), above: 'photo' },
    { op: 'setMask', id: 'even', fill: [ellipse(760, 520, 1240, 1040), ellipse(1120, 640, 620, 620, '#b0b0b0')] },
    { op: 'refineMask', id: 'even', feather: 60 },
    { op: 'addLayer', layer: group('g-retouch', '修饰') },
    { op: 'addLayer', layer: { id: 'dodge', name: '减淡 · 提亮', kind: 'solid', madeBy: 'agent', solid: { color: [255, 244, 232] }, blendMode: 'soft-light', opacity: 0.6, parentId: 'g-retouch' } },
    { op: 'setMask', id: 'dodge', fill: [ellipse(1040, 600, 460, 300), ellipse(600, 330, 320, 150), ellipse(1300, 520, 200, 220, '#909090')] },
    { op: 'refineMask', id: 'dodge', feather: 50 },
    { op: 'addLayer', layer: { id: 'burn', name: '加深 · 塑形', kind: 'solid', madeBy: 'agent', solid: { color: [84, 56, 46] }, blendMode: 'soft-light', opacity: 0.55, parentId: 'g-retouch' } },
    { op: 'setMask', id: 'burn', fill: [ellipse(1330, 820, 420, 240), ellipse(330, 430, 220, 460), ellipse(1060, 250, 200, 160, '#808080')] },
    { op: 'refineMask', id: 'burn', feather: 50 },
    { op: 'addLayer', layer: group('g-grade', '调色') },
    { op: 'addLayer', layer: adj('acr', 'Camera Raw', { type: 'camera-raw', temperature: 2, tint: 2, exposure: 0.08, contrast: 6, highlights: -16, shadows: 14, whites: 4, blacks: -6, vibrance: 8, saturation: -3 }, { parentId: 'g-grade' }) },
    { op: 'addLayer', layer: adj('curves', '曲线', { type: 'curves', points: [{ x: 0, y: 0 }, { x: 64, y: 59 }, { x: 190, y: 198 }, { x: 255, y: 255 }], channels: { red: [{ x: 0, y: 3 }, { x: 255, y: 255 }], blue: [{ x: 0, y: 8 }, { x: 255, y: 251 }] } }, { parentId: 'g-grade' }) },
    { op: 'addLayer', layer: adj('balance', '色彩平衡', { type: 'color-balance', shadow: [-5, 0, 5], mid: [3, 0, -2], highlight: [4, 1, -5], preserveLuminosity: true }, { parentId: 'g-grade' }) },
    { op: 'addLayer', layer: adj('gmap', '渐变映射 · 青橙', { type: 'gradient-map', stops: [{ pos: 0, color: [26, 44, 58] }, { pos: 0.5, color: [172, 162, 150] }, { pos: 1, color: [255, 236, 214] }] }, { parentId: 'g-grade', blendMode: 'soft-light', opacity: 0.18 }) },
    { op: 'addLayer', layer: adj('vig', '暗角', { type: 'vignette', amount: 0.3, feather: 0.6 }, { opacity: 0.8 }) },
    { op: 'addLayer', layer: adj('grain', '胶片颗粒', { type: 'grain', amount: 22, size: 2, seed: 11 }, { opacity: 0.3 }) },
    { op: 'addLayer', layer: { id: 'caption', name: '题字', kind: 'image', madeBy: 'agent', text: { content: 'S U M M E R   L I G H T', font: 'Georgia, "Times New Roman", serif', size: 46, color: [255, 248, 240], align: 'left', italic: true }, transform: { x: 110, y: 950 }, effects: { shadow: { angle: 120, distance: 5, blur: 12, color: [0, 0, 0], opacity: 0.5 } } } },
  ]);
}

/** Builds the retouch document in `dir` and returns its render. */
async function buildRetouch(dir: string): Promise<{ png: Buffer; W: number; H: number; layers: number }> {
  const { W, H } = await newProject(dir, PORTRAIT, '原片');
  const ops = retouchOps();
  const report = await applyOps(dir, ops);
  if (report.applied !== ops.length) throw new Error(`retouch batch applied ${report.applied} of ${ops.length} ops`);
  const layers = loadProject(dir).manifest.layers.length;
  return { png: await renderProjectPng(loadProject(dir)), W, H, layers };
}

/** The recorded batch run on the current engine, from the card's clean project
 *  — paper, the photo and the line drawing, the two hidden — as
 *  scripts/painted-portrait-clean.ts writes it (that one rebuilds in place and
 *  deletes under the card, so it is not called from here). */
async function buildPainted(dir: string): Promise<{ png: Buffer; ops: number; layers: number }> {
  mkdirSync(join(dir, 'images'), { recursive: true });
  copyFileSync(`${PAINTED}/proj/images/photo.png`, join(dir, 'images', 'photo.png'));
  copyFileSync(`${PAINTED}/proj/images/ink.png`, join(dir, 'images', 'ink.png'));
  const { canvas } = JSON.parse(readFileSync(`${PAINTED}/proj/manifest.json`, 'utf8')) as { canvas: { width: number; height: number } };
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({
    format: 'compo-project', version: 30, canvas,
    layers: [
      { id: 'paper', kind: 'solid', name: '画布底色', solid: { color: [244, 241, 236] } },
      { id: 'photo', kind: 'image', name: '照片', imageFile: 'images/photo.png', visible: false },
      { id: 'ink', kind: 'image', name: '线稿原稿', imageFile: 'images/ink.png', visible: false },
    ],
  }) + '\n');
  const params = JSON.parse(readFileSync(`${PAINTED}/portrait.json`, 'utf8')) as PaintedPortraitParams;
  const ops = paintedPortraitOps(params, loadProject(dir).manifest.layers);
  const report = await applyOps(dir, ops);
  if (report.applied !== ops.length) throw new Error(`painted portrait applied ${report.applied} of ${ops.length} ops`);
  const project = loadProject(dir);
  return { png: await renderProjectPng(project), ops: ops.length, layers: project.manifest.layers.length };
}

// ---- stills: the sheets and the wall ------------------------------------------
const BG = '#101216';
const saveJpeg = (cv: Canvas, name: string, quality = 88): void => {
  const buf = cv.toBuffer('image/jpeg', quality);
  writeFileSync(join(OUT, name), buf);
  console.log(`${OUT}/${name}  ${cv.width}×${cv.height}  ${(buf.length / 1024).toFixed(0)} KB`);
};

/** Rows of pictures at one scale: every picture is as tall as its row, the
 *  rows shrink together until the widest fits `width`. No text is baked in —
 *  the README says which side is "before". */
async function sheet(name: string, rows: Array<Array<string | Buffer>>, width: number, height: number, gap = 12): Promise<void> {
  const pics: Img[][] = [];
  for (const row of rows) pics.push(await Promise.all(row.map(load)));
  const rowWidth = (imgs: Img[]): number => imgs.reduce((a, i) => a + i.width / i.height, 0);
  const k = Math.min(height, ...pics.map((imgs) => (width - gap * (imgs.length - 1)) / rowWidth(imgs)));
  const totalH = Math.round(k * pics.length + gap * (pics.length - 1));
  const cv = createCanvas(width, totalH);
  const g = cv.getContext('2d');
  g.fillStyle = BG;
  g.fillRect(0, 0, width, totalH);
  let y = 0;
  for (const imgs of pics) {
    const tiles = imgs.map((img) => ({ img, w: (img.width / img.height) * k }));
    const rowW = tiles.reduce((a, t) => a + t.w, 0) + gap * (tiles.length - 1);
    let x = Math.round((width - rowW) / 2);
    for (const t of tiles) {
      g.drawImage(t.img, x, Math.round(y), Math.round(t.w), Math.round(k));
      x += Math.round(t.w) + gap;
    }
    y += k + gap;
  }
  saveJpeg(cv, name);
}

/** A grid of pictures, each fitted in its cell over a blurred, darkened copy
 *  of itself — mixed aspect ratios leave no hard bars. The blur is the
 *  picture drawn through a 24×16 canvas and stretched back. */
async function wall(name: string, files: string[], cols: number, cellW: number, cellH: number, gap = 12): Promise<void> {
  const rows = Math.ceil(files.length / cols);
  const cv = createCanvas(cols * cellW + (cols + 1) * gap, rows * cellH + (rows + 1) * gap);
  const g = cv.getContext('2d');
  g.fillStyle = BG;
  g.fillRect(0, 0, cv.width, cv.height);
  const tiny = createCanvas(24, 16);
  const tc = tiny.getContext('2d');
  for (const [i, f] of files.entries()) {
    const img = await read(f);
    const x = gap + (i % cols) * (cellW + gap), y = gap + Math.floor(i / cols) * (cellH + gap);
    g.save();
    g.beginPath();
    g.rect(x, y, cellW, cellH);
    g.clip();
    const s = Math.max(24 / img.width, 16 / img.height);
    tc.clearRect(0, 0, 24, 16);
    tc.drawImage(img, (24 - img.width * s) / 2, (16 - img.height * s) / 2, img.width * s, img.height * s);
    g.imageSmoothingEnabled = true;
    g.imageSmoothingQuality = 'high';
    g.drawImage(tiny, 0, 0, 24, 16, x - 8, y - 8, cellW + 16, cellH + 16);
    g.fillStyle = 'rgba(8, 9, 12, 0.5)';
    g.fillRect(x, y, cellW, cellH);
    g.restore();
    const f2 = Math.min(cellW / img.width, cellH / img.height);
    g.drawImage(img, Math.round(x + (cellW - img.width * f2) / 2), Math.round(y + (cellH - img.height * f2) / 2), Math.round(img.width * f2), Math.round(img.height * f2));
  }
  saveJpeg(cv, name, 86);
}

/** One square of document pixels from each picture, side by side at 1:1 —
 *  sheet() scales its rows, and scaling is what hides the strokes. */
async function detailPair(name: string, pics: Array<string | Buffer>, at: { x: number; y: number; size: number }, gap = 12): Promise<void> {
  const imgs = await Promise.all(pics.map(load));
  const cv = createCanvas(imgs.length * at.size + (imgs.length - 1) * gap, at.size);
  const g = cv.getContext('2d');
  g.fillStyle = BG;
  g.fillRect(0, 0, cv.width, cv.height);
  for (const [i, img] of imgs.entries()) {
    if (img.width < at.x + at.size || img.height < at.y + at.size) throw new Error(`${name}: the square leaves a ${img.width}×${img.height} picture`);
    g.drawImage(img, at.x, at.y, at.size, at.size, i * (at.size + gap), 0, at.size, at.size);
  }
  saveJpeg(cv, name, 92);
}

// ---- the agent-loop GIFs -----------------------------------------------------
const KW = 1080, KH = 1440;       // the key visual's canvas
const PW = 480, PH = 640;         // the picture inside a frame
const TERM_H = 104;               // the terminal strip above it
const FRAME_W = PW + 40, FRAME_H = TERM_H + PH + 36;
const SS = 1.5;                   // drawn at 1.5×: the terminal text stays crisp, the file stays small
const CHIP = [58, 122, 90];       // the date chip's green — what the closing probe reads back
// wider than its label on purpose: the closing probe reads the chip where no glyph sits
const CHIP_X = 320, CHIP_Y = 1006, CHIP_W = 440, CHIP_H = 76;
const termFont = (size: number): string => `${size}px Consolas, "Courier New", monospace`;

interface Copy {
  notes: string[]; title: string; subtitle: string; date: string; brand: string;
  font: string; noteFont: string; titleSize: number; subSize: number;
}
const COPY: Record<string, Copy> = {
  en: {
    notes: [
      'a document is a folder — manifest.json + images/',
      'import the photo, cover-fit it to the canvas',
      'Camera Raw + vignette as adjustment layers — still editable',
      'a gradient scrim, so the type will read',
      'the copy — real text layers, re-editable',
      'verify — exact pixels, no vision model needed',
    ],
    title: 'SLOW BREW', subtitle: 'Spring pour-over  ·  second store now open', date: 'MAR 15 — APR 15', brand: 'MISTFOLD COFFEE',
    font: '"Segoe UI", "Helvetica Neue", Arial, sans-serif', noteFont: '15px "Segoe UI", system-ui, sans-serif', titleSize: 128, subSize: 44,
  },
  'zh-CN': {
    notes: [
      '文档就是一个文件夹——manifest.json + images/',
      '导入照片，等比铺满画布',
      'Camera Raw 与暗角做成调整层——随时可改',
      '压一层渐变遮罩，让文字读得清',
      '文案——真正的文字图层，随时可改',
      '验证——精确到像素，不靠视觉模型',
    ],
    title: '慢煮时光', subtitle: '春季手冲特调 · 第二家门店开业', date: '3.15 — 4.15', brand: '山雾咖啡 BRAND',
    font: '"Microsoft YaHei", system-ui, sans-serif', noteFont: '15px "Microsoft YaHei", system-ui, sans-serif', titleSize: 130, subSize: 52,
  },
};

interface Stage { cmd: string; note: string; ops?: Op[]; ramp?: Op[][]; probe?: { x: number; y: number }; delayMs: number }

/** One GIF, in one language: a real project in a scratch folder, the stages
 *  applied with the real ops, every frame a real render. */
async function makeGif(lang: string, file: string): Promise<void> {
  const copy = COPY[lang];
  const work = mkdtempSync(join(tmpdir(), `compo-readme-gif-${lang}-`));
  try {
    const proj = join(work, 'kv.compo');
    const photo = await read(COFFEE);
    // cover-fit: the photo scaled to the taller side, centred
    const k = Math.max(KW / photo.width, KH / photo.height);
    const fw = photo.width * k, fh = photo.height * k;
    // the two graphics an agent would draw first: the scrim and the date chip
    const scrim = join(work, 'scrim.png');
    {
      const cv = createCanvas(KW, KH);
      const c = cv.getContext('2d');
      const grad = c.createLinearGradient(0, KH * 0.5, 0, KH);
      grad.addColorStop(0, 'rgba(0,0,0,0)');
      grad.addColorStop(1, 'rgba(0,0,0,0.82)');
      c.fillStyle = grad;
      c.fillRect(0, 0, KW, KH);
      writeFileSync(scrim, cv.toBuffer('image/png'));
    }
    const chip = join(work, 'chip.png');
    {
      const cv = createCanvas(CHIP_W, CHIP_H);
      const c = cv.getContext('2d');
      const r = CHIP_H / 2;
      c.fillStyle = `rgb(${CHIP.join(',')})`;
      c.beginPath();
      c.moveTo(r, 0);
      c.lineTo(CHIP_W - r, 0);
      c.arc(CHIP_W - r, r, r, -Math.PI / 2, Math.PI / 2);
      c.lineTo(r, CHIP_H);
      c.arc(r, r, r, Math.PI / 2, Math.PI * 1.5);
      c.fill();
      writeFileSync(chip, cv.toBuffer('image/png'));
    }
    const text = (id: string, content: string, size: number, y: number, color: number[], opacity: number): Record<string, unknown> => ({
      id, name: id, kind: 'image', madeBy: 'agent', opacity,
      text: { content, font: copy.font, size, color, align: 'center', bold: true, boxW: KW }, transform: { x: 0, y },
    });
    const white = [255, 255, 255];
    const type = (opacity: number): Record<string, unknown>[] => [
      { op: 'addLayer', layer: { id: 'chip', name: 'date chip', kind: 'image', madeBy: 'agent', transform: { x: CHIP_X, y: CHIP_Y } }, imageSource: chip },
      { op: 'addLayer', layer: text('date', copy.date, 40, CHIP_Y + 10, white, opacity) },
      { op: 'addLayer', layer: text('title', copy.title, copy.titleSize, 850, white, opacity) },
      { op: 'addLayer', layer: text('subtitle', copy.subtitle, copy.subSize, 1096, [228, 232, 238], opacity) },
      { op: 'addLayer', layer: text('brand', copy.brand, 36, 1330, [200, 205, 212], opacity) },
    ];
    const TYPE_IDS = ['date', 'title', 'subtitle', 'brand'];
    const at = (opacity: number): Op[] => batch(TYPE_IDS.map((id) => ({ op: 'updateLayer', id, patch: { opacity } })));

    const stages: Stage[] = [
      { cmd: `compo new kv.compo --width ${KW} --height ${KH}`, note: copy.notes[0], delayMs: 1100 },
      {
        cmd: 'compo apply kv.compo 01-photo.json', note: copy.notes[1], delayMs: 1400,
        ops: batch([{ op: 'addLayer', layer: { id: 'photo', name: 'photo', kind: 'image', madeBy: 'agent', transform: { x: (KW - fw) / 2, y: (KH - fh) / 2, width: fw, height: fh } }, imageSource: COFFEE }]),
      },
      {
        cmd: 'compo apply kv.compo 02-grade.json', note: copy.notes[2], delayMs: 1400,
        ops: batch([
          { op: 'addLayer', layer: adj('raw', 'Camera Raw', { type: 'camera-raw', temperature: -3, contrast: 10, highlights: -18, shadows: 10, vibrance: 12, saturation: -2 }) },
          { op: 'addLayer', layer: adj('vig', 'Vignette', { type: 'vignette', amount: 0.32, feather: 0.6 }) },
        ]),
      },
      {
        cmd: 'compo apply kv.compo 03-scrim.json', note: copy.notes[3], delayMs: 1200,
        ops: batch([{ op: 'addLayer', layer: { id: 'scrim', name: 'scrim', kind: 'image', madeBy: 'agent', transform: { x: 0, y: 0 } }, imageSource: scrim }]),
      },
      { cmd: 'compo apply kv.compo 04-type.json', note: copy.notes[4], delayMs: 900, ops: batch(type(0.3)), ramp: [at(0.65), at(1)] },
      { cmd: 'compo probe kv.compo --at 338,1044', note: copy.notes[5], probe: { x: 338, y: 1044 }, delayMs: 2600 },
    ];

    const frames: Array<{ rgba: Uint8ClampedArray; delayMs: number }> = [];
    let probeOut = '';
    let frameIdx = 0;
    /** one composed frame at SS×: the terminal strip, then the picture over a transparency checker */
    const composeFrame = (img: Img | null, cmd: string, note: string, typing: number) => {
      const big = createCanvas(Math.round(FRAME_W * SS), Math.round(FRAME_H * SS));
      const c = big.getContext('2d');
      c.scale(SS, SS);
      c.fillStyle = '#16181d';
      c.fillRect(0, 0, FRAME_W, TERM_H);
      // the prompt chevron and the cursor are drawn as paths: U+276F and U+258D are tofu in Consolas
      c.strokeStyle = '#3fb950';
      c.lineWidth = 2.4;
      c.lineCap = 'round';
      c.lineJoin = 'round';
      c.beginPath();
      c.moveTo(21, 25);
      c.lineTo(29, 30.5);
      c.lineTo(21, 36);
      c.stroke();
      c.fillStyle = '#e6edf3';
      c.font = termFont(17);
      const shown = typing > 0 ? cmd.slice(0, Math.ceil(cmd.length * typing)) : cmd;
      c.fillText(shown, 42, 36);
      if (typing > 0) {
        c.fillRect(44 + c.measureText(shown).width, 22, 8, 15);
      } else {
        c.fillStyle = '#9db89d';
        c.font = copy.noteFont;
        c.fillText(note, 22, 68);
        if (probeOut) {
          c.fillStyle = '#d2a8ff';
          c.font = termFont(14);
          c.fillText(`→ ${probeOut}`, 22, 90);
        }
      }
      c.fillStyle = '#0b0c0f';
      c.fillRect(0, TERM_H, FRAME_W, FRAME_H - TERM_H);
      for (let y = 0; y < PH; y += 16) {
        for (let x = 0; x < PW; x += 16) {
          c.fillStyle = (x / 16 + y / 16) % 2 === 0 ? '#23262c' : '#1b1e23';
          c.fillRect(20 + x, TERM_H + 18 + y, Math.min(16, PW - x), Math.min(16, PH - y));
        }
      }
      if (img) c.drawImage(img, 20, TERM_H + 18, PW, PH);
      if (process.env.DEMO_FRAMES) {
        mkdirSync(process.env.DEMO_FRAMES, { recursive: true });
        writeFileSync(join(process.env.DEMO_FRAMES, `${lang}-f${String(frameIdx).padStart(2, '0')}.png`), big.toBuffer('image/png'));
      }
      frameIdx++;
      return new Uint8ClampedArray(c.getImageData(0, 0, big.width, big.height).data);
    };
    /** an empty document renders transparent — the checker alone stands for it */
    const render = async (): Promise<Img | null> => {
      const png = await renderProjectPng(loadProject(proj));
      const img = await fromPng(png);
      return loadProject(proj).manifest.layers.length ? img : null;
    };

    await newProject(proj, COFFEE, 'photo', false, { W: KW, H: KH });
    let lastCmd = '';
    for (const [i, stage] of stages.entries()) {
      const before = await render();
      if (stage.cmd !== lastCmd) {
        // the command typed over the picture as it stands
        frames.push({ rgba: composeFrame(before, stage.cmd, stage.note, 0.55), delayMs: 420 });
        lastCmd = stage.cmd;
      }
      if (stage.ops) await applyOps(proj, stage.ops);
      if (stage.probe) {
        const p = await probeProject(proj, { points: [stage.probe] });
        const q = p.points[0];
        probeOut = `{"r":${q.r},"g":${q.g},"b":${q.b},"a":${q.a}}`;
        if (q.r !== CHIP[0] || q.g !== CHIP[1] || q.b !== CHIP[2]) throw new Error(`${lang}: the probe read ${probeOut}, not the chip's ${CHIP.join(',')}`);
      }
      frames.push({ rgba: composeFrame(await render(), stage.cmd, stage.note, 0), delayMs: stage.ramp ? 900 : stage.delayMs });
      for (const step of stage.ramp ?? []) {
        await applyOps(proj, step);
        frames.push({ rgba: composeFrame(await render(), stage.cmd, stage.note, 0), delayMs: 260 });
      }
      if (i === stages.length - 1) frames.push({ rgba: frames[frames.length - 1].rgba, delayMs: 1800 });
    }
    const gif = encodeGif(Math.round(FRAME_W * SS), Math.round(FRAME_H * SS), frames, { maxColors: 256, perFramePalette: true, dither: true, refine: 3 });
    writeFileSync(join(OUT, file), gif);
    console.log(`${OUT}/${file} — ${frames.length} frames at ${Math.round(FRAME_W * SS)}×${Math.round(FRAME_H * SS)}, ${(gif.length / 1e6).toFixed(2)} MB`);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

// ---- what runs ----------------------------------------------------------------
if (what === 'showcase') {
  const dir = rest[0] ?? join(mkdtempSync(join(tmpdir(), 'compo-readme-')), 'retouch.compo');
  const { W, H, layers } = await buildRetouch(dir);
  console.log(`${dir}: ${W}×${H}, ${layers} layers`);
}
if (want('sheets')) {
  const work = mkdtempSync(join(tmpdir(), 'compo-readme-retouch-'));
  try {
    const { png } = await buildRetouch(join(work, 'retouch.compo'));
    await sheet('sheet-retouch.jpg', [[PORTRAIT, png]], 1920, 620);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  await sheet('sheet-cutout.jpg', [
    ['corpus/product-retouch/materials/raw/raw-sneaker-studio.jpg', run('corpus/product-retouch/T01-white-bg', '2026-11-14')],
    ['corpus/product-retouch/materials/raw/raw-watch-dark.jpg', run('corpus/product-retouch/T02-dark-cutout', '2026-11-14')],
  ], 1920, 560);
  await sheet('sheet-idphoto.jpg', [[
    'corpus/id-photo/materials/raw/raw-man-gray.jpg',
    run('corpus/id-photo/T01-three-bg', '2026-11-15', 'white/deliverable.jpg'),
    run('corpus/id-photo/T01-three-bg', '2026-11-15', 'blue/deliverable.jpg'),
    run('corpus/id-photo/T01-three-bg', '2026-11-15', 'red/deliverable.jpg'),
  ]], 1920, 620);
}
if (want('portrait')) {
  const work = mkdtempSync(join(tmpdir(), 'compo-readme-painted-'));
  try {
    const { png, ops, layers } = await buildPainted(join(work, 'portrait.compo'));
    console.log(`painted portrait: ${ops} ops, ${layers} layers`);
    await sheet('sheet-portrait.jpg', [[PAINTED_PHOTO, png]], 1014, 632);
    await detailPair('detail-portrait.jpg', [PAINTED_PHOTO, png], PAINTED_DETAIL);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
if (want('wall')) {
  await wall('wall-campaign.jpg', [
    run('corpus/creator-covers/T03-cover-knowledge', '2026-11-14'),
    run('corpus/ops-visual/T01-key-visual', '2026-11-15'),
    run('corpus/creator-covers/T01-cover-personal', '2026-11-14'),
    run('corpus/editorial-image/T03-photo-text', '2026-11-15'),
    run('corpus/ecommerce-ad-creatives/T03-callouts', '2026-11-14-standard'),
    run('corpus/ecommerce-campaign-pages/T01-kv', '2026-11-09-headphones-yellow-bg'),
    run('corpus/wedding-studio/T03-album-spread', '2026-11-14'),
    run('corpus/ops-visual/T02-channel-set', '2026-11-15', 'wx900/deliverable.jpg'),
    run('corpus/appstore-screenshots/T02-device-set', '2026-11-14', 'ipad/deliverable.jpg'),
  ], 3, 780, 520);
}
if (want('gif')) {
  await makeGif('en', 'agent-loop.gif');
  await makeGif('zh-CN', 'agent-loop.zh-CN.gif');
}
