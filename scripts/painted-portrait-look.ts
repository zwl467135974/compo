/**
 * The painted portrait's looking glass — what the face line's scripts share
 * (scripts/painted-portrait-*.ts): the task card's photo with its parse,
 * its painting as RGBA, crops side by side, the regions' numbers.
 *
 * Nothing here writes into the card. Everything a script draws goes to
 * scratch/face/out/ (git-ignored). Run the scripts from the repo root.
 *
 * The card is cases/task-corpus/portrait-painted-001; its `proj` is the
 * project as the batch left it (the photo layer hidden, carrying its parse).
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createCanvas, loadImage, type Canvas } from '@napi-rs/canvas';
import { renderSubset } from '../src/render-view.js';
import { loadProject } from '../src/loader.js';
import { rleDecodeFaceParse } from '../src/paint/face-parse-core.js';

export const CARD = resolve('cases/task-corpus/portrait-painted-001');
export const OUT = resolve('scratch/face/out');
mkdirSync(OUT, { recursive: true });

export interface Pic { w: number; h: number; d: Uint8ClampedArray }
export type Box = [number, number, number, number];
/** a raster canvas (createCanvas without its svg flag) */
export type CanvasOf = Canvas;

/** a picture file as RGBA */
export async function rgba(file: string): Promise<Pic> {
  const img = await loadImage(readFileSync(resolve(file)));
  const cv = createCanvas(img.width, img.height);
  const ctx = cv.getContext('2d');
  ctx.drawImage(img, 0, 0);
  return { w: img.width, h: img.height, d: ctx.getImageData(0, 0, img.width, img.height).data };
}

/** a picture file by a bare name — the card's (`photo`, `deliverable`, `hand-made`) — or by a path from the repo root */
/** the card's pictures by name: what a script takes for `photo`, `deliverable` and `hand-made` */
const CARD_IMAGES: Record<string, string> = { photo: 'materials/portrait-base.png', deliverable: 'deliverable.png', 'hand-made': 'hand-made.png' };

/** a picture file by one of the card's names (`photo`, `deliverable`, `hand-made`) — or by a path from the repo root */
export function resolveImage(name: string): string {
  if (CARD_IMAGES[name]) return resolve(CARD, CARD_IMAGES[name]);
  if (!/[\\/]/.test(name) && !/\.[a-z]+$/i.test(name)) throw new Error(`"${name}" is neither one of the card's pictures (${Object.keys(CARD_IMAGES).join(', ')}) nor a path with its extension`);
  return resolve(name);
}

/** a picture as a canvas, to draw into another */
export function canvasOf(pic: Pic): CanvasOf {
  const cv = createCanvas(pic.w, pic.h);
  const id = cv.getContext('2d').createImageData(pic.w, pic.h);
  id.data.set(pic.d);
  cv.getContext('2d').putImageData(id, 0, 0);
  return cv;
}

/** the card's photo (rendered from its project) with its parse, one label per pixel */
export async function load(): Promise<{ w: number; h: number; d: Uint8ClampedArray; labels: Uint8Array }> {
  const proj = resolve(CARD, 'proj');
  const m = loadProject(proj).manifest;
  const fp = m.layers.find((l) => l.id === 'photo')?.faceParse as { W: number; H: number; rle: number[] } | undefined;
  const labels = fp ? rleDecodeFaceParse(fp.rle, fp.W, fp.H) : null;
  if (!labels) throw new Error(`the card's photo carries no parse (${proj}) — run the batch once and the parse is set on it`);
  const w = m.canvas.width, h = m.canvas.height;
  const shot = await renderSubset({ root: proj, manifest: m }, ['photo']);
  return { w, h, labels, d: shot.canvas.getContext('2d').getImageData(0, 0, w, h).data };
}

/** the card's painting as the batch left it, without its eyes' detail — what the detail is designed over */
export async function paintingWithoutDetail(): Promise<Pic> {
  const proj = resolve(CARD, 'proj');
  const m = loadProject(proj).manifest;
  const ids = m.layers.filter((l) => l.id !== 'painted-detail' && l.visible !== false).map((l) => l.id);
  if (!m.layers.some((l) => l.id === 'painted-detail')) return rgba(resolve(CARD, 'deliverable.png'));
  const shot = await renderSubset({ root: proj, manifest: m }, ids);
  const { width, height } = shot.canvas;
  return { w: width, h: height, d: shot.canvas.getContext('2d').getImageData(0, 0, width, height).data };
}

/** a picture written under scratch/face/out/ */
export function save(pic: Pic, name: string): string {
  const file = resolve(OUT, name);
  const cv = createCanvas(pic.w, pic.h);
  const id = cv.getContext('2d').createImageData(pic.w, pic.h);
  id.data.set(pic.d);
  cv.getContext('2d').putImageData(id, 0, 0);
  writePng(cv, file);
  return file;
}

/** a canvas written as a PNG */
export function writePng(cv: CanvasOf, file: string): string {
  writeFileSync(file, cv.toBuffer('image/png'));
  return file;
}

/** the pictures' crops of one box, side by side at a zoom (a zoom under 1 is smoothed; a zoom of 1 or more shows the pixels) */
export function pair(name: string, pics: Pic[], box: Box, zoom = 1): string {
  const [x0, y0, x1, y1] = box;
  const cw = Math.round((x1 - x0) * zoom), ch = Math.round((y1 - y0) * zoom), gap = 8;
  const cv = createCanvas(pics.length * cw + (pics.length - 1) * gap, ch);
  const ctx = cv.getContext('2d');
  ctx.fillStyle = '#e2e2e2';
  ctx.fillRect(0, 0, cv.width, cv.height);
  pics.forEach((pic, k) => {
    ctx.imageSmoothingEnabled = zoom < 1;
    ctx.drawImage(canvasOf(pic), x0, y0, x1 - x0, y1 - y0, k * (cw + gap), 0, cw, ch);
  });
  return writePng(cv, resolve(OUT, `${name}.png`));
}

/** mean |ΔRGB| of b against a, over the pixels where `mask` is set (every pixel without a mask) */
export function meanAbs(a: Pic, b: Pic, mask?: ArrayLike<number>): { mean: number; signed: number[]; n: number } {
  const n = a.w * a.h;
  let abs = 0, count = 0;
  const signed = [0, 0, 0];
  for (let i = 0; i < n; i++) {
    if (mask && !mask[i]) continue;
    for (let c = 0; c < 3; c++) { const dl = b.d[i * 4 + c] - a.d[i * 4 + c]; abs += Math.abs(dl); signed[c] += dl; }
    count++;
  }
  return { mean: count ? abs / (count * 3) : 0, signed: signed.map((v) => (count ? v / count : 0)), n: count };
}

/** an RGBA picture over a base, straight alpha */
export function overPic(base: Pic, top: Pic): Pic {
  const out = new Uint8ClampedArray(base.d);
  for (let i = 0; i < base.w * base.h; i++) {
    const a = top.d[i * 4 + 3] / 255;
    if (a <= 0) continue;
    for (let c = 0; c < 3; c++) out[i * 4 + c] = Math.round(top.d[i * 4 + c] * a + base.d[i * 4 + c] * (1 - a));
  }
  return { w: base.w, h: base.h, d: out };
}
