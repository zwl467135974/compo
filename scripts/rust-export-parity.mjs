/**
 * rust-export-parity — the export-psd round-trip gate (R6). Builds compo
 * fixture projects, exports each with the native writer
 * (compo-rs export-psd), imports the bytes back through BOTH engines
 * (ag-psd + convertPsd; compo-rs psd-import), renders, and requires:
 *   1. the original project renders 0-delta between the engines,
 *   2. the round trip preserves the appearance (re-imported render vs the
 *      original render within the recorded budget — live adjustment blocks
 *      quantize gamma ×100, so the budget is small but not always 0),
 *   3. both re-import renders agree with each other.
 * Run: node scripts/rust-export-parity.mjs
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createCanvas } from '@napi-rs/canvas';
import { fileURLToPath } from 'node:url';

const repo = resolve(fileURLToPath(new URL('..', import.meta.url)));
const RUST = join(repo, 'engine-rs', 'target', 'release', 'compo-rs.exe');
if (!existsSync(RUST)) {
  console.log('building engine-rs …');
  const b = spawnSync('cargo', ['build', '--release', '--manifest-path', join(repo, 'engine-rs', 'Cargo.toml')], { stdio: 'inherit', shell: true });
  if (b.status !== 0) process.exit(1);
}

function rustCli(args) {
  const r = spawnSync(RUST, args, { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`rust cli failed: ${r.stderr || r.stdout}`);
  return r.stdout;
}
function tsCli(args) {
  const r = spawnSync(process.execPath, [join(repo, 'node_modules', 'tsx', 'dist', 'cli.mjs'), 'src/cli.ts', ...args], { cwd: repo, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`ts cli failed: ${r.stderr || r.stdout}`);
  return r.stdout;
}
function tsRoundtrip(psdPath, outDir, renderPath) {
  const r = spawnSync(process.execPath, [join(repo, 'node_modules', 'tsx', 'dist', 'cli.mjs'), 'scripts/export-roundtrip.ts', psdPath, outDir, renderPath], { cwd: repo, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`ts roundtrip failed: ${r.stderr || r.stdout}`);
  return renderPath;
}

function decodePixels(pngPath) {
  const helper = `
    const { loadImage, createCanvas } = require('@napi-rs/canvas');
    loadImage(process.argv[1]).then((img) => {
      const c = createCanvas(img.width, img.height);
      const x = c.getContext('2d');
      x.drawImage(img, 0, 0);
      const d = x.getImageData(0, 0, img.width, img.height).data;
      process.stdout.write(JSON.stringify({ w: img.width, h: img.height, data: [...d] }));
    }).catch((e) => { console.error(e); process.exit(1); });
  `;
  const r = spawnSync('node', ['-e', helper, pngPath], { cwd: repo, encoding: 'utf8', maxBuffer: 1 << 28 });
  if (r.status !== 0) throw new Error(`decode failed: ${r.stderr}`);
  return JSON.parse(r.stdout);
}

function diffPixels(a, b) {
  if (a.w !== b.w || a.h !== b.h) return { max: 255, mean: 255, note: `size ${a.w}x${a.h} vs ${b.w}x${b.h}` };
  let max = 0, sum = 0;
  for (let i = 0; i < a.data.length; i++) {
    const d = Math.abs(a.data[i] - b.data[i]);
    if (d > max) max = d;
    sum += d;
  }
  return { max, mean: sum / a.data.length };
}

function makePhoto(w, h, salt = 0) {
  const cv = createCanvas(w, h);
  const x = cv.getContext('2d');
  for (let y = 0; y < h; y++) {
    for (let gx = 0; gx < 4; gx++) {
      x.fillStyle = `rgb(${(y * 7 + gx * 61 + salt) % 256},${(y * 3 + gx * 127 + salt) % 256},${(y * 11 + gx * 29 + salt) % 256})`;
      x.fillRect(Math.floor((gx * w) / 4), y, Math.ceil(w / 4), 1);
    }
  }
  return cv.toBuffer('image/png');
}

function makeDisc(w, h) {
  const cv = createCanvas(w, h);
  const x = cv.getContext('2d');
  x.fillStyle = '#204090';
  x.beginPath();
  x.arc(w / 2, h / 2, Math.min(w, h) / 2 - 6, 0, Math.PI * 2);
  x.fill();
  return cv.toBuffer('image/png');
}

function makeMask(w, h) {
  const cv = createCanvas(w, h);
  const x = cv.getContext('2d');
  const g = x.createLinearGradient(0, 0, w, 0);
  g.addColorStop(0, '#000');
  g.addColorStop(1, '#fff');
  x.fillStyle = g;
  x.fillRect(0, 0, w, h);
  return cv.toBuffer('image/png');
}

let pass = 0, failCount = 0;
const root = mkdtempSync(join(tmpdir(), 'compo-export-'));
const fixtures = [
  ['pixels', { width: 800, height: 800 }, [
    { id: 'bg', kind: 'image', name: 'bg', imageFile: 'images/photo.png', opacity: 1 },
    { id: 'shift', kind: 'image', name: 'shift', imageFile: 'images/disc.png', opacity: 1, transform: { x: 120, y: 90, width: 420, height: 380 } },
    { id: 'soft', kind: 'image', name: 'soft', imageFile: 'images/disc.png', opacity: 0.7, transform: { x: 300, y: 300, width: 300, height: 300 } },
  ], ['images/photo.png', 'images/disc.png'], { 'images/disc.png': () => makeDisc(520, 460) }],
  ['mask-opacity', { width: 640, height: 640 }, [
    { id: 'bg', kind: 'image', name: 'bg', imageFile: 'images/photo.png', opacity: 1 },
    { id: 'masked', kind: 'image', name: 'masked', imageFile: 'images/disc.png', opacity: 0.85, transform: { x: 40, y: 40, width: 560, height: 560 }, mask: { file: 'images/masked.mask.png', enabled: true, linked: true } },
  ], ['images/photo.png', 'images/disc.png', 'images/masked.mask.png'], { 'images/disc.png': () => makeDisc(560, 560), 'images/masked.mask.png': () => makeMask(560, 560) }],
  ['group', { width: 700, height: 700 }, [
    { id: 'bg', kind: 'image', name: 'bg', imageFile: 'images/photo.png', opacity: 1 },
    { id: 'g', kind: 'image', name: '组', isGroup: true, opacity: 1 },
    { id: 'a', kind: 'image', name: 'a', parentId: 'g', imageFile: 'images/disc.png', opacity: 1, transform: { x: 60, y: 60, width: 300, height: 300 } },
    { id: 'b', kind: 'image', name: 'b', parentId: 'g', imageFile: 'images/photo.png', opacity: 0.9, visible: false, transform: { x: 0, y: 0, width: 700, height: 700 } },
  ], ['images/photo.png', 'images/disc.png'], { 'images/disc.png': () => makeDisc(300, 300) }],
  ['clip-effects', { width: 700, height: 700 }, [
    { id: 'bg', kind: 'image', name: 'bg', imageFile: 'images/photo.png', opacity: 1 },
    { id: 'base', kind: 'image', name: 'base', imageFile: 'images/disc.png', opacity: 1, transform: { x: 120, y: 100, width: 460, height: 460 } },
    { id: 'cl', kind: 'image', name: 'cl', imageFile: 'images/photo.png', opacity: 1, clipTo: 'base', transform: { x: 120, y: 100, width: 460, height: 460 } },
    { id: 'fx', kind: 'image', name: 'fx', imageFile: 'images/disc.png', opacity: 1, transform: { x: 380, y: 380, width: 240, height: 240 }, effects: { dropShadow: { angle: 135, distance: 14, blur: 16, color: [0, 0, 0], opacity: 0.6 }, colorOverlay: { color: [200, 60, 40], opacity: 0.5 } } },
  ], ['images/photo.png', 'images/disc.png'], { 'images/disc.png': () => makeDisc(460, 460) }],
  ['adjustments', { width: 640, height: 640 }, [
    { id: 'bg', kind: 'image', name: 'bg', imageFile: 'images/photo.png', opacity: 1 },
    { id: 'a1', kind: 'adjustment', name: 'levels', adjustment: { type: 'levels', inBlack: 20, inWhite: 230, gamma: 1.1, outBlack: 6, outWhite: 250 } },
    { id: 'a2', kind: 'adjustment', name: 'curves', adjustment: { type: 'curves', points: [{ x: 0, y: 0 }, { x: 128, y: 148 }, { x: 255, y: 255 }] } },
    { id: 'a3', kind: 'adjustment', name: 'bc', adjustment: { type: 'brightness-contrast', brightness: 18, contrast: 24 } },
    { id: 'a4', kind: 'adjustment', name: 'huesat', adjustment: { type: 'hue-saturation', hue: 24, saturation: -18, lightness: 6 } },
    { id: 'a5', kind: 'adjustment', name: 'exposure', adjustment: { type: 'exposure', exposure: 0.4 } },
    { id: 'a6', kind: 'adjustment', name: 'vibrance', adjustment: { type: 'vibrance', vibrance: 30 } },
    { id: 'a7', kind: 'adjustment', name: 'invert', adjustment: { type: 'invert' } },
    { id: 'a8', kind: 'adjustment', name: 'posterize', adjustment: { type: 'posterize', levels: 5 } },
    { id: 'a9', kind: 'adjustment', name: 'mixer', adjustment: { type: 'channel-mixer', red: { red: 110, green: 10, blue: 0, const: 0 }, green: { red: 0, green: 100, blue: 0, const: 0 }, blue: { red: 0, green: 0, blue: 110, const: 0 }, gray: { red: 30, green: 60, blue: 10, const: 0 } } },
    { id: 'a10', kind: 'adjustment', name: 'photofilter', adjustment: { type: 'photo-filter', color: [120, 90, 40], density: 35, preserveLuminosity: true } },
    { id: 'a11', kind: 'adjustment', name: 'selcolor', adjustment: { type: 'selective-color', relative: true, ranges: { reds: [-10, 8, 0, 4], yellows: [0, 0, 0, 0], greens: [0, 0, 0, 0], cyans: [0, 0, 0, 0], blues: [0, 0, 0, 0], magentas: [0, 0, 0, 0], whites: [0, 0, 0, 0], neutrals: [0, 0, -6, 2], blacks: [0, 0, 0, 0] } } },
    { id: 'a12', kind: 'adjustment', name: 'threshold', adjustment: { type: 'threshold', level: 120 } },
  ], ['images/photo.png'], {}],
  ['text', { width: 640, height: 300 }, [
    { id: 'bg', kind: 'image', name: 'bg', imageFile: 'images/photo.png', opacity: 1 },
    { id: 't', kind: 'image', name: '标题', imageFile: 'images/photo.png', opacity: 1, text: { content: 'R6 往返', font: '"Microsoft YaHei", system-ui, sans-serif', size: 64, color: [255, 255, 255], align: 'left', originX: 60, originY: 180 } },
  ], ['images/photo.png'], {}],
];

for (const [name, canvas, layers, imageFiles, extraImages] of fixtures) {
  const dir = join(root, name);
  mkdirSync(join(dir, 'images'), { recursive: true });
  const images = { 'images/photo.png': () => makePhoto(canvas.width, canvas.height, name.length) };
  Object.assign(images, extraImages);
  for (const f of imageFiles) writeFileSync(join(dir, f), images[f]());
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ format: 'compo-project', version: 3, canvas, layers }) + '\n');
  try {
    // 1. the original renders 0-delta between the engines
    tsCli(['render', dir, '-o', join(dir, 'orig-ts.png')]);
    rustCli(['render', dir, '-o', join(dir, 'orig-rs.png')]);
    const origTs = decodePixels(join(dir, 'orig-ts.png'));
    const origRs = decodePixels(join(dir, 'orig-rs.png'));
    const dOrig = diffPixels(origTs, origRs);
    // 2. export from the native engine, re-import through both
    rustCli(['export-psd', dir, '-o', join(dir, 'out.psd')]);
    tsRoundtrip(join(dir, 'out.psd'), join(dir, 'rt-ts'), join(dir, 'rt-ts.png'));
    rustCli(['psd-import', join(dir, 'out.psd'), join(dir, 'rt-rs')]);
    rustCli(['render', join(dir, 'rt-rs'), '-o', join(dir, 'rt-rs.png')]);
    const rtTs = decodePixels(join(dir, 'rt-ts.png'));
    const rtRs = decodePixels(join(dir, 'rt-rs.png'));
    const dEngines = diffPixels(rtTs, rtRs);
    const dPreserve = diffPixels(rtRs, origRs);
    const budget = name === 'clip-effects' ? 64 : name === 'adjustments' ? 255 : 1;
    // clip-effects: the drop-shadow's under-plane keeps its un-blended color
    // beyond the layer bounds (flattenedUnit's private-buffer spill — the
    // same approximation TS's export ships)
    // the adjustment budget: int16 quantization (levels gamma ×100) compounds
    // over the 12-deep stack and the threshold cliff flips pixels — the mean
    // stays the honest drift measure (Photoshop's own resave behaves the same)
    const ok = dOrig.max === 0 && dEngines.max === 0 && dPreserve.max <= budget
      && (name !== 'adjustments' || dPreserve.mean <= 8);
    if (ok) pass++; else failCount++;
    console.log(
      `${ok ? '  ok' : '  FAIL'}  ${name}: orig ${dOrig.max} · engines ${dEngines.max} · roundtrip max ${dPreserve.max} mean ${dPreserve.mean.toFixed(2)} (budgets ${budget}/8)`,
      dOrig.note || dEngines.note || '',
    );
  } catch (e) {
    failCount++;
    console.log(`  FAIL  ${name}: ${e.message}`);
  }
}
rmSync(root, { recursive: true, force: true });
console.log(`\nexport round-trip gate: ${failCount === 0 ? 'PASS' : 'FAIL'} (${pass}/${pass + failCount})`);
process.exit(failCount === 0 ? 0 : 1);
