/**
 * The eyes' detail over the card's painting, without laying a layer: the
 * measurement, the design, the strokes rasterized by the shared brush, and
 * the pictures to read it by — the loop the detail stage is tuned in
 * (render, look, change a number, run again). The base is the card's
 * painting as the batch left it WITHOUT its detail layer, so what is shown
 * is the design as given, not the design over the committed one.
 *
 * Run, from the repo root:
 *   npx tsx scripts/painted-portrait-eye-detail.ts [tag] [zoom] ['{"lashes":{"count":20}}']
 * The third argument is the op's knobs, as JSON (strength, crease, band,
 * liner, lashes, corner, lower, sclera, iris; false turns a part off).
 *
 * Writes, under scratch/face/out/:
 *   eye-detail-<tag>-<zoom>x.png      per eye: the photo | the painting | the painting with the detail
 *   eye-detail-<tag>-face.png         the face at 1×, and the painting with the detail at 2.5×
 *   eye-detail-<tag>-layer-<zoom>x.png the detail's strokes alone, over grey
 *   eye-detail-<tag>-both.png         the painting with the detail, whole
 *   eye-detail-<tag>-layer.png        the detail layer alone (straight alpha)
 */
import { canvasOf, load, OUT, overPic, paintingWithoutDetail, rgba, resolveImage, save, writePng, type Box, type CanvasOf, type Pic } from './painted-portrait-look.js';
import { createCanvas } from '@napi-rs/canvas';
import { resolve } from 'node:path';
import { measurePortraitEye } from '../src/paint/portrait-eye.js';
import { designPortraitEye, EYE_DETAIL_DEFAULTS, type PortraitEyeDetailParams } from '../src/paint/portrait-eye-detail.js';
import { detailParams, type PortraitDetailOp } from '../src/ops-portrait.js';
import { rasterizeFieldStrokes, type FieldStrokePlan } from '../src/paint/field-strokes.js';
import { PARSE } from '../src/paint/portrait-regions.js';
import { components } from '../src/paint/portrait-fields.js';

const TAG = process.argv[2] ?? `now-${Date.now().toString(36)}`;
const ZOOM = Number(process.argv[3] ?? 6);
const over = process.argv[4] ? (JSON.parse(process.argv[4]) as Partial<PortraitEyeDetailParams>) : {};

const { w, h, d, labels } = await load();
const n = w * h;
const bin = new Float32Array(n);
for (let i = 0; i < n; i++) bin[i] = labels[i] === PARSE.eyeA || labels[i] === PARSE.eyeB ? 1 : 0;
const { lab, comps } = components(bin, w, h);
const boxes: Box[] = [];
for (const c of comps) {
  if (c.size < 80) continue;
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let i = 0; i < n; i++) if (lab[i] === c.label) { const x = i % w, y = (i - x) / w; x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  boxes.push([x0, y0, x1, y1]);
}
boxes.sort((a, b) => a[0] - b[0]);
const photo = await rgba(resolveImage('photo'));
const base = await paintingWithoutDetail();

const measures = boxes.map((box) => measurePortraitEye(d, box, w, h));
for (const m of measures) console.log(m.note);
// the two pupils are one size: where an eye's own was not read, the other's is
const read = measures.filter((m) => m.pupil.measured);
const pupilRatio = read.length ? read.reduce((s, m) => s + m.pupil.r / m.iris.r, 0) / read.length : EYE_DETAIL_DEFAULTS.pupilRatio;
// the knobs resolved as the op resolves them (a part's unnamed knobs stay at their defaults; false turns a part off)
const asked = detailParams({ source: 'photo', id: 'detail', ...over } as unknown as PortraitDetailOp, 'painted-portrait-eye-detail');
const params: PortraitEyeDetailParams = { ...asked, pupilRatio };
const plan: FieldStrokePlan = { strokes: [], stops: [], seeds: 0 };
measures.forEach((m, i) => {
  // the left eye's inner corner is its right end, the right eye's its left
  const res = designPortraitEye(m, i === 0 ? 'right' : 'left', params, 7 + i);
  plan.strokes.push(...res.strokes);
  console.log(res.notes.join('\n'));
});
const detail: Pic = { w, h, d: rasterizeFieldStrokes(plan, w, h) };
const both = overPic(base, detail);
save(detail, `eye-detail-${TAG}-layer.png`);
save(both, `eye-detail-${TAG}-both.png`);

const panel = (src: CanvasOf, box: Box, zoom: number): CanvasOf => {
  const [x0, y0, x1, y1] = box, W = x1 - x0 + 1, H = y1 - y0 + 1;
  const cv = createCanvas(W * zoom, H * zoom), g = cv.getContext('2d');
  g.imageSmoothingEnabled = zoom < 4; g.imageSmoothingQuality = 'high';
  g.drawImage(src, x0, y0, W, H, 0, 0, W * zoom, H * zoom);
  return cv;
};
interface Row { cells: CanvasOf[]; label: string }
const sheet = (rows: Row[], gap: number, file: string): void => {
  const rowH = (row: Row): number => Math.max(0, ...row.cells.map((c) => c.height));
  const TW = Math.max(...rows.map((row) => row.cells.reduce((s, p) => s + p.width, 0) + gap * Math.max(0, row.cells.length - 1)));
  const TH = rows.reduce((s, row) => s + rowH(row) + 26, gap) - gap + 26;
  const cv = createCanvas(TW, TH), g = cv.getContext('2d');
  g.fillStyle = '#e6e6e6'; g.fillRect(0, 0, TW, TH);
  g.fillStyle = '#222222'; g.font = '16px sans-serif';
  let y = 4;
  for (const row of rows) {
    g.fillText(row.label, 6, y + 16);
    y += 26;
    let x = 0;
    for (const p of row.cells) { g.drawImage(p, x, y); x += p.width + gap; }
    y += rowH(row);
  }
  console.log(writePng(cv, resolve(OUT, file)));
};
const srcP = canvasOf(photo), srcB = canvasOf(base), srcD = canvasOf(both);
const grey = canvasOf({ w, h, d: greyPic(detail) });
const margins: Box[] = boxes.map((b) => [Math.max(0, b[0] - 36), Math.max(0, b[1] - 26), Math.min(w - 1, b[2] + 36), Math.min(h - 1, b[3] + 26)]);
sheet(margins.map((box, i) => ({ label: `eye ${i}: the photo | the painting | the painting with the detail  (${ZOOM}×)`, cells: [panel(srcP, box, ZOOM), panel(srcB, box, ZOOM), panel(srcD, box, ZOOM)] })), 10, `eye-detail-${TAG}-${ZOOM}x.png`);
sheet(margins.map((box, i) => ({ label: `eye ${i}: the detail's strokes alone  (${ZOOM}×)`, cells: [panel(grey, box, ZOOM)] })), 10, `eye-detail-${TAG}-layer-${ZOOM}x.png`);
const first = margins[0]!, last = margins[margins.length - 1]!;
const face: Box = [Math.max(0, first[0] - 60), Math.max(0, first[1] - 70), Math.min(w - 1, last[2] + 60), Math.min(h - 1, first[3] + 110)];
sheet([
  { label: 'the photo | the painting | the painting with the detail', cells: [panel(srcP, face, 1), panel(srcB, face, 1), panel(srcD, face, 1)] },
  { label: 'the painting with the detail  (2.5×)', cells: [panel(srcD, face, 2.5)] },
], 12, `eye-detail-${TAG}-face.png`);

/** the detail layer composited over mid-grey: the strokes without the painting under them */
function greyPic(layer: Pic): Uint8ClampedArray {
  const out = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h * 4; i += 4) {
    const a = layer.d[i + 3]! / 255;
    out[i] = Math.round(layer.d[i]! * a + 138 * (1 - a));
    out[i + 1] = Math.round(layer.d[i + 1]! * a + 138 * (1 - a));
    out[i + 2] = Math.round(layer.d[i + 2]! * a + 138 * (1 - a));
    out[i + 3] = 255;
  }
  return out;
}
