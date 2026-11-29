/**
 * What measurePortraitEye finds, drawn over the card's photo at 6× — the
 * detail stage's anchors, read by eye: the lid's edge, the lower lid, the
 * lash band's top, the fold, the iris, the pupil, the reflections, the
 * corners. Prints each eye's note, colours and curves.
 *
 * Run, from the repo root:
 *   npx tsx scripts/painted-portrait-eye-measure.ts [tag]
 * Writes scratch/face/out/eye-measure-<tag>.png (default tag: now).
 */
import { canvasOf, load, OUT, rgba, resolveImage, writePng, type Box, type CanvasOf } from './painted-portrait-look.js';
import { createCanvas } from '@napi-rs/canvas';
import { resolve } from 'node:path';
import { measurePortraitEye } from '../src/paint/portrait-eye.js';
import { PARSE } from '../src/paint/portrait-regions.js';
import { components } from '../src/paint/portrait-fields.js';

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
const S = 6, M = 26;
const panels: CanvasOf[] = [];
const tag = process.argv[2] ?? `now-${Date.now().toString(36)}`;
const r3 = (c: number[]): string => c.map((v) => Math.round(v)).join(',');
for (const box of boxes) {
  const eye = measurePortraitEye(d, box, w, h);
  console.log(eye.note);
  console.log('  colours: ' + Object.entries(eye.colours).map(([k, v]) => `${k} (${r3(v)})`).join('  '));
  console.log('  ends:   ' + eye.ends.map((v) => `(${r3(v)})`).join('  '));
  console.log(`  pupil: (${eye.pupil.cx.toFixed(1)},${eye.pupil.cy.toFixed(1)}) r ${eye.pupil.r.toFixed(1)}${eye.pupil.measured ? '' : " (the prior's)"}  glints: ${eye.glints.map((g) => `[${g.x0},${g.y0}..${g.x1},${g.y1}] (${r3(g.color)})`).join(' ')}`);
  console.log('  corners:' + eye.corners.map((c) => ` (${c.x.toFixed(1)},${c.y.toFixed(1)})`).join(''));
  const col = (name: string, arr: Float32Array): void => console.log(`  ${name.padEnd(7)}: ` + Array.from(arr, (v) => (Number.isNaN(v) ? '  -' : v.toFixed(1))).join(' '));
  col('lid', eye.lid);
  col('lower', eye.lower);
  col('band', eye.band);
  col('crease', eye.crease);
  col('dark', eye.dark);
  const X0 = Math.max(0, box[0] - M), Y0 = Math.max(0, box[1] - M), X1 = Math.min(w - 1, box[2] + M), Y1 = Math.min(h - 1, box[3] + M);
  const W = X1 - X0 + 1, H = Y1 - Y0 + 1;
  const c = createCanvas(W * S, H * S);
  const g = c.getContext('2d');
  g.imageSmoothingEnabled = true; g.imageSmoothingQuality = 'high';
  g.drawImage(canvasOf(photo), X0, Y0, W, H, 0, 0, W * S, H * S);
  const P = (x: number, y: number): [number, number] => [(x - X0 + 0.5) * S, (y - Y0 + 0.5) * S];
  const line = (pts: Array<[number, number]>, colour: string, dash: number[] = []): void => {
    g.strokeStyle = colour; g.lineWidth = 1.4; g.lineCap = 'round'; g.setLineDash(dash);
    g.beginPath();
    pts.forEach(([x, y], k) => { const [px, py] = P(x, y); if (k === 0) g.moveTo(px, py); else g.lineTo(px, py); });
    g.stroke();
    g.setLineDash([]);
  };
  const at = (x: number, y: number): [number, number] => [x + 0.5 - X0, y + 0.5 - Y0];
  const len = eye.xb - eye.xa + 1;
  line(Array.from({ length: len }, (_, i) => at(eye.xa + i, eye.lid[i]!)), 'rgba(0,255,255,0.95)');
  line(Array.from({ length: len }, (_, i) => at(eye.xa + i, eye.lower[i]!)), 'rgba(60,255,60,0.95)');
  line(Array.from({ length: len }, (_, i) => at(eye.xa + i, eye.lid[i]! - eye.band[i]!)), 'rgba(255,255,255,0.9)', [6, 4]);
  const fold: Array<[number, number]> = [];
  for (let i = 0; i < len; i++) if (!Number.isNaN(eye.crease[i])) fold.push(at(eye.xa + i, eye.crease[i]!));
  if (fold.length) line(fold, 'rgba(255,230,0,0.95)');
  { const [ix, iy] = P(eye.iris.cx, eye.iris.cy); g.strokeStyle = 'rgba(255,60,60,0.95)'; g.lineWidth = 1.4; g.beginPath(); g.arc(ix, iy, eye.iris.r * S, 0, Math.PI * 2); g.stroke(); }
  { const [px, py] = P(eye.pupil.cx, eye.pupil.cy); g.strokeStyle = 'rgba(80,120,255,0.95)'; g.lineWidth = 1.4; g.beginPath(); g.arc(px, py, Math.max(2, eye.pupil.r * S), 0, Math.PI * 2); g.stroke(); }
  for (const q of eye.glints) { const [ax, ay] = P(q.x0, q.y0), [bx, by] = P(q.x1 + 1, q.y1 + 1); g.strokeStyle = 'rgba(255,0,255,0.95)'; g.lineWidth = 1.4; g.strokeRect(ax, ay, bx - ax, by - ay); }
  for (const c2 of eye.corners) { const [px, py] = P(c2.x, c2.y); g.strokeStyle = 'rgba(255,160,0,0.95)'; g.lineWidth = 1.4; g.beginPath(); g.moveTo(px - 9, py); g.lineTo(px + 9, py); g.moveTo(px, py - 9); g.lineTo(px, py + 9); g.stroke(); }
  panels.push(c);
}
const gap = 12;
const TW = panels.reduce((s, p) => s + p.width, 0) + gap * Math.max(0, panels.length - 1), TH = Math.max(0, ...panels.map((p) => p.height));
const sheet = createCanvas(TW, TH);
const s = sheet.getContext('2d');
s.fillStyle = '#e2e2e2'; s.fillRect(0, 0, TW, TH);
let x = 0;
for (const p of panels) { s.drawImage(p, x, 0); x += p.width + gap; }
console.log(writePng(sheet, resolve(OUT, `eye-measure-${tag}.png`)) + '  (cyan: the lid\'s edge · green: the lower lid · white dashed: the lash band\'s top · yellow: the fold · red: the iris · blue: the pupil · magenta: the reflections · orange: the corners)');
