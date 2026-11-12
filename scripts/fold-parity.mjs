/**
 * fold-parity — cross-engine pin for the clipFold render (TS mirror vs
 * engine-rs): a project with clipFold:true children covering the fold
 * shape's edges (partial alpha, child opacity, blend fallback, effects
 * base, chained clip, clipped adjustment), rendered by BOTH engines and
 * diffed. Run: node scratch/fold-parity.mjs
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createCanvas } from '@napi-rs/canvas';
import { fileURLToPath } from 'node:url';

const repo = resolve(fileURLToPath(new URL('..', import.meta.url)));
const RUST = join(repo, 'engine-rs', 'target', 'release', 'compo-rs.exe');
const dir = join(repo, 'scratch', 'fold-parity');
rmSync(dir, { recursive: true, force: true });
mkdirSync(join(dir, 'images'), { recursive: true });

const png = (cv) => cv.toBuffer('image/png');
const grad = (w, h) => {
  const cv = createCanvas(w, h);
  const c = cv.getContext('2d');
  const g = c.createLinearGradient(0, 0, w, h);
  g.addColorStop(0, '#c8443c');
  g.addColorStop(0.5, '#e8a860');
  g.addColorStop(1, '#3a6ac8');
  c.fillStyle = g;
  c.fillRect(0, 0, w, h);
  return png(cv);
};
const disc = (w, h, alpha) => {
  const cv = createCanvas(w, h);
  const c = cv.getContext('2d');
  c.fillStyle = `rgba(40, 160, 90, ${alpha})`;
  c.beginPath();
  c.arc(w / 2, h / 2, Math.min(w, h) / 2 - 4, 0, Math.PI * 2);
  c.fill();
  return png(cv);
};
const field = (w, h) => {
  const cv = createCanvas(w, h);
  const c = cv.getContext('2d');
  for (let y = 0; y < h; y += 8) {
    c.fillStyle = y % 16 === 0 ? '#202838' : '#2c3448';
    c.fillRect(0, y, w, 8);
  }
  return png(cv);
};

writeFileSync(join(dir, 'images', 'grad.png'), grad(420, 320));
writeFileSync(join(dir, 'images', 'disc-o.png'), disc(300, 260, 1));
writeFileSync(join(dir, 'images', 'disc-p.png'), disc(300, 260, 0.55));
writeFileSync(join(dir, 'images', 'field.png'), field(520, 400));

// renderSubtree order = array order (bottom-up): base BEFORE its children
const layers = [
  { id: 'bg', kind: 'image', name: 'bg', imageFile: 'images/field.png', opacity: 1, transform: { x: 0, y: 0, width: 520, height: 400 } },
  // pair 1: opaque child, full opacity — the fold standard
  { id: 'b1', kind: 'image', name: 'b1', imageFile: 'images/grad.png', opacity: 1, transform: { x: 20, y: 20, width: 420, height: 320 } },
  { id: 'c1', kind: 'image', name: 'c1', imageFile: 'images/disc-o.png', opacity: 1, clipTo: 'b1', clipFold: true, transform: { x: 60, y: 50, width: 300, height: 260 } },
  // pair 2: partial-alpha child
  { id: 'b2', kind: 'image', name: 'b2', imageFile: 'images/grad.png', opacity: 1, transform: { x: 480, y: 20, width: 420, height: 320 } },
  { id: 'c2', kind: 'image', name: 'c2', imageFile: 'images/disc-p.png', opacity: 1, clipTo: 'b2', clipFold: true, transform: { x: 520, y: 50, width: 300, height: 260 } },
  // pair 3: child opacity 0.7 (consumed by the fold)
  { id: 'b3', kind: 'image', name: 'b3', imageFile: 'images/grad.png', opacity: 1, transform: { x: 20, y: 420, width: 420, height: 320 } },
  { id: 'c3', kind: 'image', name: 'c3', imageFile: 'images/disc-o.png', opacity: 0.7, clipTo: 'b3', clipFold: true, transform: { x: 60, y: 450, width: 300, height: 260 } },
  // pair 4: blend fallback — a multiply child never folds
  { id: 'b4', kind: 'image', name: 'b4', imageFile: 'images/grad.png', opacity: 1, transform: { x: 480, y: 420, width: 420, height: 320 } },
  { id: 'c4', kind: 'image', name: 'c4', imageFile: 'images/disc-o.png', opacity: 1, clipTo: 'b4', clipFold: true, blendMode: 'multiply', transform: { x: 520, y: 450, width: 300, height: 260 } },
  // pair 5: base carries a drop shadow (under-effects stay beneath the ink)
  { id: 'b5', kind: 'image', name: 'b5', imageFile: 'images/grad.png', opacity: 1, transform: { x: 20, y: 820, width: 420, height: 320 }, effects: { dropShadow: { angle: 135, distance: 10, blur: 12, color: [0, 0, 0], opacity: 0.5 } } },
  { id: 'c5', kind: 'image', name: 'c5', imageFile: 'images/disc-o.png', opacity: 1, clipTo: 'b5', clipFold: true, transform: { x: 60, y: 850, width: 300, height: 260 } },
  // pair 6: chained clip — c7 clips onto c6 which clips onto b6: neither folds
  { id: 'b6', kind: 'image', name: 'b6', imageFile: 'images/grad.png', opacity: 1, transform: { x: 480, y: 820, width: 420, height: 320 } },
  { id: 'c6', kind: 'image', name: 'c6', imageFile: 'images/disc-o.png', opacity: 1, clipTo: 'b6', clipFold: true, transform: { x: 520, y: 850, width: 300, height: 260 } },
  { id: 'c7', kind: 'image', name: 'c7', imageFile: 'images/disc-p.png', opacity: 1, clipTo: 'c6', clipFold: true, transform: { x: 560, y: 880, width: 240, height: 200 } },
  // pair 7: a clipped ADJUSTMENT never folds (kind gate)
  { id: 'b7', kind: 'image', name: 'b7', imageFile: 'images/grad.png', opacity: 1, transform: { x: 20, y: 1220, width: 420, height: 320 } },
  { id: 'a7', kind: 'adjustment', name: 'a7', clipTo: 'b7', opacity: 1, adjustment: { type: 'brightness-contrast', brightness: 30, contrast: 20 } },
];

writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ format: 'compo-project', version: 5, canvas: { width: 920, height: 1560 }, layers }) + '\n');

const run = (cmd, args) => {
  const r = spawnSync(cmd, args, { cwd: repo, encoding: 'utf8', shell: true });
  if (r.status !== 0) throw new Error(`${cmd} failed: ${r.stderr || r.stdout}`);
};
run('npx', ['tsx', 'src/cli.ts', 'render', dir.replace(/^\\\\/, ''), '-o', join(dir, 'out-ts.png')]);
run(RUST, ['render', dir, '-o', join(dir, 'out-rs.png')]);

const { loadImage } = await import('@napi-rs/canvas');
const { readFileSync } = await import('node:fs');
const [a, b] = await Promise.all([loadImage(readFileSync(join(dir, 'out-rs.png'))), loadImage(readFileSync(join(dir, 'out-ts.png')))]);
if (a.width !== b.width || a.height !== b.height) throw new Error(`size ${a.width}x${a.height} vs ${b.width}x${b.height}`);
const ca = createCanvas(a.width, a.height);
const cb = createCanvas(b.width, b.height);
ca.getContext('2d').drawImage(a, 0, 0);
cb.getContext('2d').drawImage(b, 0, 0);
const da = ca.getContext('2d').getImageData(0, 0, a.width, a.height).data;
const db = cb.getContext('2d').getImageData(0, 0, b.width, b.height).data;
let max = 0, sum = 0, over1 = 0;
for (let i = 0; i < da.length; i++) {
  const d = Math.abs(da[i] - db[i]);
  if (d > max) max = d;
  sum += d;
  if (d > 1) over1++;
}
console.log(`fold-parity (ts vs rs, ${a.width}x${a.height}): max ${max} mean ${(sum / da.length).toFixed(4)} px>1 ${over1}`);
process.exit(max === 0 ? 0 : 1);
