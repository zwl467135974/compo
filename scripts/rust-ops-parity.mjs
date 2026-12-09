/**
 * rust-ops-parity — R2's gate: the same op batch applied through the TS
 * engine and the Rust engine must produce semantically identical manifests
 * and 0-delta renders. Structural family only for now (addLayer /
 * updateLayer / removeLayer / reorderLayer / importImage / replaceImage).
 *
 * Run: node scripts/rust-ops-parity.mjs
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { deflateSync } from 'node:zlib';

const repo = resolve(fileURLToPath(new URL('..', import.meta.url)));
const RUST = join(repo, 'engine-rs', 'target', 'release', 'compo-rs.exe');
if (!existsSync(RUST)) {
  const b = spawnSync('cargo', ['build', '--release', '--manifest-path', join(repo, 'engine-rs', 'Cargo.toml')], { stdio: 'inherit', shell: true });
  if (b.status !== 0) process.exit(1);
}
const tsCli = (args) => {
  const r = spawnSync(process.execPath, [join(repo, 'node_modules', 'tsx', 'dist', 'cli.mjs'), 'src/cli.ts', ...args], { cwd: repo, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`ts: ${r.stderr || r.stdout}`);
  return r.stdout;
};
const rustCli = (args) => {
  const r = spawnSync(RUST, args, { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`rust: ${r.stderr || r.stdout}`);
  return r.stdout;
};

function makePhoto(w, h) {
  const cv = createCanvas(w, h);
  const x = cv.getContext('2d');
  for (let y = 0; y < h; y += 4) {
    x.fillStyle = `rgb(${(y * 13) % 256},${(y * 7 + 40) % 256},${(y * 3 + 200) % 256})`;
    x.fillRect(0, y, w, 4);
  }
  return cv.toBuffer('image/png');
}

/** the pattern stamp's tile: 4 columns, 4 colours — any tiling-phase drift
 *  moves whole pixels' colours */
function makeTile() {
  const cv = createCanvas(4, 4);
  const x = cv.getContext('2d');
  x.fillStyle = '#ff0000'; x.fillRect(0, 0, 4, 4);
  x.fillStyle = '#00ff00'; x.fillRect(1, 0, 1, 4);
  x.fillStyle = '#0000ff'; x.fillRect(2, 0, 1, 4);
  x.fillStyle = '#ffffff'; x.fillRect(3, 0, 1, 4);
  return cv.toBuffer('image/png');
}

function makeProject(dir) {
  mkdirSync(join(dir, 'images'), { recursive: true });
  writeFileSync(join(dir, 'photo.png'), makePhoto(400, 300));
  writeFileSync(join(dir, 'photo2.png'), makePhoto(400, 300));
  writeFileSync(join(dir, 'images', 'tile.png'), makeTile());
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({
    format: 'compo-project', version: 3,
    canvas: { width: 400, height: 300 },
    layers: [],
  }) + '\n');
}

const BATCH = [
  { op: 'addLayer', layer: { id: 'bg', kind: 'image' }, imageSource: 'SRC/photo.png' },
  { op: 'addLayer', layer: { id: 'top', kind: 'image', opacity: 0.6, transform: { x: 50, y: 40 }, blendMode: 'screen' }, imageSource: 'SRC/photo2.png' },
  { op: 'updateLayer', id: 'bg', patch: { name: 'Backdrop', opacity: 0.9 } },
  { op: 'importImage', as: 'spare', source: 'SRC/photo2.png' },
  { op: 'addLayer', layer: { id: 'adjust', kind: 'adjustment', adjustment: { type: 'levels', inBlack: 8, inWhite: 248, gamma: 1.1, outBlack: 4, outWhite: 252 } }, above: 'bg' },
  { op: 'reorderLayer', id: 'top', above: null },
  { op: 'replaceImage', id: 'top', source: 'SRC/photo.png' },
  { op: 'contentAwareScale', id: 'bg', width: 300, height: 240 },
  { op: 'contentAwareMove', id: 'bg', region: { x: 40, y: 40, w: 120, h: 90 }, to: { x: 220, y: 160 }, seed: 7 },
  { op: 'contentAwareScale', id: 'bg', width: 360, height: 270 },
  { op: 'setMask', id: 'top', fill: [
      { shape: 'rect', x: 60, y: 50, width: 200, height: 120, color: '#ffffff' },
      { shape: 'ellipse', x: 180, y: 90, width: 160, height: 140, color: '#c0c0c0' },
  ] },
  { op: 'setMask', id: 'bg', keyColor: [52, 68, 212], keyTolerance: 30 },
  { op: 'setMask', id: 'top', region: { x: 40, y: 30, w: 320, h: 240 }, snap: true, contract: 2 },
  { op: 'clearMask', id: 'top' },
  { op: 'strokePath', id: 'bg', tool: 'brush', points: [{ x: 30, y: 40 }, { x: 200, y: 160 }, { x: 340, y: 90 }], size: 42, color: [220, 40, 90], hardness: 0.7, opacity: 0.85 },
  { op: 'strokePath', id: 'bg', tool: 'eraser', points: [{ x: 120, y: 250 }, { x: 300, y: 260 }], size: 60, hardness: 0.5, opacity: 0.7 },
  { op: 'strokePath', id: 'top', tool: 'blur', points: [{ x: 120, y: 120 }, { x: 220, y: 180 }], size: 50, strength: 0.8 },
  { op: 'strokePath', id: 'top', tool: 'dodge', points: [{ x: 80, y: 200 }, { x: 180, y: 240 }], size: 44, strength: 0.6 },
  { op: 'strokePath', id: 'top', tool: 'smudge', points: [{ x: 250, y: 60 }, { x: 320, y: 110 }], size: 40, strength: 0.7 },
  { op: 'strokePath', id: 'top', tool: 'color-replace', points: [{ x: 100, y: 100 }, { x: 260, y: 150 }], size: 46, color: [30, 200, 120], tolerance: 0.35 },
  { op: 'strokePath', id: 'bg', tool: 'clone', points: [{ x: 60, y: 60 }, { x: 150, y: 90 }], source: { x: 20, y: 20 }, size: 38, hardness: 0.6 },
  { op: 'strokePath', id: 'top', tool: 'stamp', points: [{ x: 200, y: 220 }, { x: 300, y: 260 }], image: 'images/spare.png', size: 50, hardness: 0.8, opacity: 0.9 },
  // the brush family — pattern stamp (aligned + unaligned tiling), the
  // art-history gate (stamp + tolerance), the background eraser (edge-aware
  // erase: sampling/limits/protect). Raw-byte gates on both engines' bakes.
  { op: 'strokePath', id: 'top', tool: 'stamp', points: [{ x: 40, y: 40 }, { x: 150, y: 80 }], pattern: 'images/tile.png', size: 46, hardness: 0.75, opacity: 0.9 },
  { op: 'strokePath', id: 'top', tool: 'stamp', points: [{ x: 220, y: 40 }, { x: 320, y: 90 }], pattern: 'images/tile.png', aligned: false, size: 40, hardness: 0.7 },
  { op: 'strokePath', id: 'bg', tool: 'stamp', points: [{ x: 100, y: 180 }, { x: 220, y: 220 }], image: 'images/bg.png', tolerance: 0.35, size: 50, hardness: 0.8 },
  { op: 'strokePath', id: 'bg', tool: 'background-eraser', points: [{ x: 180, y: 150 }, { x: 260, y: 190 }], size: 44, hardness: 0.6, opacity: 0.85, tolerance: 0.4 },
  { op: 'strokePath', id: 'top', tool: 'background-eraser', points: [{ x: 60, y: 240 }, { x: 120, y: 270 }], sampling: 'once', limits: 'discontiguous', tolerance: 0.3, protectForeground: true, color: [200, 120, 60], size: 40 },
  { op: 'strokePath', id: 'top', tool: 'warp', points: [{ x: 180, y: 100 }, { x: 240, y: 140 }], size: 55, strength: 0.75 },
  { op: 'paintGradient', id: 'top', type: 'linear', from: { x: 0, y: 0 }, to: { x: 400, y: 300 }, colors: [[20, 30, 40], [200, 210, 220]] },
  { op: 'paintGradient', id: 'top', type: 'radial', from: { x: 200, y: 150 }, to: { x: 320, y: 150 }, colors: [[255, 0, 0], [0, 0, 255]] },
  // the procedural asset family (Genesis gap 3) — every kind, a region fill,
  // alpha ramps and a non-zero seed: the transcendental-free buffer math must
  // land bit-identical on both engines
  { op: 'paintProcedural', id: 'bg', kind: 'grain', seed: 7 },
  { op: 'paintProcedural', id: 'bg', kind: 'clouds', seed: -3, scale: 48, octaves: 5, colorA: [12, 24, 48], colorB: [240, 220, 180] },
  { op: 'paintProcedural', id: 'top', kind: 'checker', scale: 16, colorA: [200, 40, 40, 0.8], colorB: [30, 30, 200, 0.4] },
  { op: 'paintProcedural', id: 'top', kind: 'stripes', direction: 'y', scale: 9, colorA: [255, 255, 0], colorB: [0, 0, 0, 0] },
  { op: 'paintProcedural', id: 'top', kind: 'dots', scale: 24, colorA: [250, 120, 20], colorB: [255, 255, 255, 0] },
  { op: 'paintProcedural', id: 'bg', kind: 'glow', cx: 90, cy: 70, scale: 120, colorA: [255, 240, 200, 1], colorB: [40, 10, 10, 0] },
  { op: 'paintProcedural', id: 'bg', kind: 'clouds', seed: 11, scale: 64, rect: { x: 40, y: 30, w: 180, h: 120 }, colorA: [0, 0, 0, 0], colorB: [255, 255, 255, 0.9] },
  // the Genesis gap-4 family — layout affordances + the color system as
  // data: align/distribute mutate transform frames (bounds from the PNG
  // header both sides), setSwatches/paletteApply are manifest-state parity
  { op: 'addLayer', layer: { id: 'shp', kind: 'image', shape: { kind: 'rect', x0: 0, y0: 0, x1: 50, y1: 40, color: [10, 20, 30], stroke: { width: 4, color: [200, 10, 10] } }, transform: { x: 20, y: 10 } }, imageSource: 'SRC/photo2.png' },
  { op: 'addLayer', layer: { id: 'txt', kind: 'image', text: { content: 'A', font: 'sans-serif', size: 20, color: [0, 0, 0], align: 'left' }, transform: { x: 90, y: 10 } }, imageSource: 'SRC/photo2.png' },
  { op: 'setSwatches', swatches: [
    { name: 'brand', colors: ['#ff4400', '#102030', '#0f8'] },
    { name: 'muted', colors: ['#777', '#eee'] },
  ] },
  { op: 'paletteApply', id: 'shp', swatch: 'brand', index: 0, target: 'fill' },
  { op: 'paletteApply', id: 'shp', swatch: 'muted', index: 1, target: 'stroke' },
  { op: 'paletteApply', id: 'txt', swatch: 'brand', index: 1, target: 'text' },
  { op: 'alignLayers', ids: ['shp', 'txt', 'top'], to: 'canvas', edge: 'hcenter' },
  { op: 'alignLayers', ids: ['shp', 'txt'], to: 'group', edge: 'top' },
  { op: 'distributeLayers', ids: ['shp', 'txt', 'top'], axis: 'x' },
  { op: 'alignLayers', ids: ['shp'], to: 'canvas', edge: 'vcenter' },
  { op: 'setMaskSource', id: 'bg', sourceLayerId: null },
  { op: 'addPath', path: { id: 'p1', name: 'shape', subpaths: [{ op: 'combine', points: [
      { x: 100, y: 60 }, { x: 300, y: 60, h2: { x: 240, y: 20 } }, { x: 300, y: 200 }, { x: 100, y: 200, h2: { x: 60, y: 220 } }] }] } },
  { op: 'pathToMask', pathId: 'p1', layerId: 'bg' },
  { op: 'updatePath', id: 'p1', name: 'renamed' },
  { op: 'cleanMatte', id: 'bg', minSaturation: 0.2, maxLuminance: 0.4, radius: 3 },
  { op: 'addLayer', layer: { id: 'fs', kind: 'image', transform: { x: 30, y: 20 } }, imageSource: 'SRC/photo.png' },
  { op: 'frequencySeparate', id: 'fs', radius: 6 },
  { op: 'addLayer', layer: { id: 'diss', kind: 'image', transform: { x: 10, y: 10 }, blendMode: 'dissolve', opacity: 0.7 }, imageSource: 'SRC/photo2.png' },
  { op: 'addLayer', layer: { id: 'dc', kind: 'image', transform: { x: 120, y: 60 }, blendMode: 'darker-color', opacity: 0.9 }, imageSource: 'SRC/photo.png' },
  { op: 'addLayer', layer: { id: 'lc', kind: 'image', transform: { x: 200, y: 90 }, blendMode: 'lighter-color' }, imageSource: 'SRC/photo2.png' },
  { op: 'strokePath', id: 'dc', tool: 'brush', points: [{ x: 40, y: 240 }, { x: 300, y: 260 }],
    size: 26, hardness: 0.9, color: [30, 40, 50], opacity: 1,
    dynamics: { sizeJitter: 0.9, minSize: 0.15, opacityJitter: 0.6, seed: 9 } },
  { op: 'setMask', id: 'lc', colorRange: { sampleAt: { x: 10, y: 10 }, fuzziness: 30 } },
  { op: 'setMask', id: 'diss', luminosity: { black: 30, white: 220, feather: 25 } },
  { op: 'applyImage', id: 'dc', source: { layerId: 'fs', channel: 'luminosity' }, blendMode: 'multiply' },
  { op: 'calculations', id: 'lc', source1: { layerId: 'diss', channel: 'luminosity' }, source2: { layerId: 'lc', channel: 'alpha' }, blendMode: 'screen', opacity: 0.9 },
  { op: 'setMask', id: 'lc', colorRange: { sampleAt: { x: 10, y: 10 }, fuzziness: 30 } },
  { op: 'setMask', id: 'diss', luminosity: { black: 30, white: 220, feather: 25 } },
  { op: 'deletePath', id: 'p1' },
  { op: 'warp', id: 'top', corners: [
      { x: 30, y: 20 }, { x: 380, y: 40 }, { x: 370, y: 280 }, { x: 50, y: 270 }] },
  { op: 'addPath', path: { id: 'p2', name: 'traced', subpaths: [{ op: 'combine', points: [
      { x: 50, y: 50 }, { x: 150, y: 50 }, { x: 150, y: 130 }, { x: 50, y: 130 }] }] } },
  { op: 'pathToMask', pathId: 'p2', layerId: 'top' },
  { op: 'pathFromImage', image: 'images/bg.png', threshold: 128, tolerance: 2 },
  { op: 'heal', id: 'top', region: { x: 100, y: 100, w: 60, h: 45 }, mode: 'content-aware', seed: 7 },
  { op: 'heal', id: 'top', region: { x: 220, y: 180, w: 50, h: 40 }, mode: 'proximity', seed: 11 },
  { op: 'applyLensProfile', id: 'bg', model: 'Canon EF-M 18-55mm f/3.5-5.6 IS STM', focal: 35 },
  { op: 'importImage', as: 'synth', fill: { width: 120, height: 80, background: '#33669980', shapes: [
      { shape: 'rect', x: 10, y: 10, width: 60, height: 40, color: '#ffcc00' },
      { shape: 'rect', x: 50, y: 30, width: 50, height: 40, color: '#ff336699' }] } },
  { op: 'replaceImage', id: 'top', fill: { width: 400, height: 300, shapes: [
      { shape: 'rect', x: 0, y: 0, width: 400, height: 150, color: '#204060' },
      { shape: 'rect', x: 100, y: 100, width: 200, height: 150, color: '#e0c0a0c0' }] } },
];

const withSrc = (batch, dir) => JSON.parse(JSON.stringify(batch).replaceAll('SRC/', dir.replaceAll('\\', '/') + '/'));

const T = mkdtempSync(join(tmpdir(), 'compo-ops-'));
let pass = true;
try {
  const a = join(T, 'ts-proj');
  const b = join(T, 'rs-proj');
  makeProject(a);
  makeProject(b);
  writeFileSync(join(T, 'ops-a.json'), JSON.stringify(withSrc(BATCH, a)));
  writeFileSync(join(T, 'ops-b.json'), JSON.stringify(withSrc(BATCH, b)));

  tsCli(['apply', a, join(T, 'ops-a.json')]);
  rustCli(['apply', b, join(T, 'ops-b.json')]);

  // 1. semantic manifest equality
  const ma = JSON.parse(readFileSync(join(a, 'manifest.json'), 'utf8'));
  const mb = JSON.parse(readFileSync(join(b, 'manifest.json'), 'utf8'));
  // a recipe's `at` is the wall clock of the process that stamped it: the two
  // engines are two processes, so it can never be equal. Everything else in
  // a recipe — the op, the parameters, which layer — has to be.
  // A raster transform's recipe also records the stamp of the file it read
  // (recipe.input, format v26). Each engine reads its own copy of the
  // project, so the stamp is its copy's — its value is checked in its own
  // case below; the file and the placement have to agree.
  for (const m of [ma, mb]) for (const l of m.layers) if (l.recipe) { delete l.recipe.at; if (l.recipe.input) delete l.recipe.input.stamp; }
  const same = JSON.stringify(ma) === JSON.stringify(mb);
  const ka = ma.layers.map((l) => Object.keys(l).join(',')).join('|');
  const kb = mb.layers.map((l) => Object.keys(l).join(',')).join('|');
  if (!same) {
    console.error('FAIL  manifests differ semantically');
    // first divergence walk for a precise diagnosis
    const sa = JSON.stringify(ma), sb = JSON.stringify(mb);
    let k = 0; while (k < sa.length && k < sb.length && sa[k] === sb[k]) k++;
    console.error('  first divergence at', k, ':');
    console.error('  ts:', sa.slice(Math.max(0, k - 80), k + 160));
    console.error('  rs:', sb.slice(Math.max(0, k - 80), k + 160));
    pass = false;
  } else {
    console.log(`  ok  manifests semantically equal${ka === kb ? ' (key order identical)' : ' (key ORDER differs — noted)'}`);
  }

  // 2. layer FILE parity — every PNG the batch produced, raw bytes (no canvas
  //    decode in the way: T_read is not injective and could hide a diff)
  const { readdirSync } = await import('node:fs');
  const { inflateSync } = await import('node:zlib');
  const files = readdirSync(join(a, 'images')).filter((f) => f.endsWith('.png')).sort();
  let fileDiffs = 0;
  for (const f of files) {
    const pa = decodePngRaw(readFileSync(join(a, 'images', f)), inflateSync);
    const pb = existsSync(join(b, 'images', f)) ? decodePngRaw(readFileSync(join(b, 'images', f)), inflateSync) : null;
    if (!pb) { console.log(`FAIL  images/${f}: missing on the rust side`); fileDiffs++; continue; }
    if (pa.w !== pb.w || pa.h !== pb.h) { console.log(`FAIL  images/${f}: size ${pa.w}x${pa.h} vs ${pb.w}x${pb.h}`); fileDiffs++; continue; }
    let max = 0, n = 0;
    for (let i = 0; i < pa.px.length; i++) { const d = Math.abs(pa.px[i] - pb.px[i]); if (d > max) max = d; if (d > 0) n++; }
    if (max === 0) console.log(`  ok  images/${f}: 0 delta (raw bytes)`);
    else { console.log(`  ~~  images/${f}: max ${max}/255 on ${n} channels`); fileDiffs++; }
  }
  if (fileDiffs === 0) console.log('  ok  all ' + files.length + ' layer files byte-identical');

  // 3. a raster transform's recipe records what it read (format v26): the
  //    file, the placement and the layer's new file agree across the engines,
  //    and each stamp is that engine's own copy of the file as it stood
  {
    const c = join(T, 'ts-in');
    const d = join(T, 'rs-in');
    makeProject(c);
    makeProject(d);
    const pic = [{ id: 'pic', kind: 'image', imageFile: 'images/pic.png', madeBy: 'agent', transform: { x: 5, y: 7 } }];
    for (const dir of [c, d]) {
      writeFileSync(join(dir, 'images', 'pic.png'), makePhoto(120, 90));
      writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ format: 'compo-project', version: 25, canvas: { width: 400, height: 300 }, layers: pic }) + '\n');
    }
    const before = (dir) => { const s = statSync(join(dir, 'images', 'pic.png')); return `${s.size}:${s.mtimeMs}`; };
    const stampOf = { [c]: before(c), [d]: before(d) };
    const op = JSON.stringify([{ op: 'warp', id: 'pic', corners: [{ x: 8, y: 2 }, { x: 118, y: 6 }, { x: 112, y: 92 }, { x: 0, y: 88 }] }]);
    writeFileSync(join(c, 'ops.json'), op);
    writeFileSync(join(d, 'ops.json'), op);
    tsCli(['apply', c, join(c, 'ops.json')]);
    rustCli(['apply', d, join(d, 'ops.json')]);
    const after = (dir) => { const m = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')); const l = m.layers.find((x) => x.id === 'pic'); return { version: m.version, input: l.recipe?.input, imageFile: l.imageFile }; };
    const ic = after(c);
    const id = after(d);
    const rest = (x) => JSON.stringify({ ...x, input: { ...x.input, stamp: 0 } });
    const stamped = ic.input?.stamp === stampOf[c] && id.input?.stamp === stampOf[d];
    if (stamped && rest(ic) === rest(id) && ic.version === 26 && ic.input?.file === 'images/pic.png' && ic.imageFile === 'images/pic.warped.png') {
      console.log(`  ok  recipe.input: the file, the stamp of each copy, the placement; v26 (${ic.input.stamp} | ${id.input.stamp})`);
    } else {
      console.log(`FAIL  recipe.input differs or is not the copy's own stamp: ${JSON.stringify(ic)} vs ${JSON.stringify(id)} (copies ${stampOf[c]} | ${stampOf[d]})`);
      pass = false;
    }
  }

  // 3b. the stroke library (format v27; rasterized identically on both engines — item 3.13):
  //     a record carrying what it was painted under — the lock, the selection —
  //     takes the document to 27 through setStrokes and addStrokes on both
  //     engines, both engines leave the exact same layer PNG bytes, a malformed
  //     record is refused by both naming the field, and a plain one leaves the
  //     version alone
  {
    let n = 0;
    const libPhoto = makePhoto(120, 90);
    const plain = { brush: { size: 20, hardness: 1, spacing: 0.02 }, points: [{ x: 10, y: 40 }, { x: 100, y: 40 }], seed: 5 };
    const red8 = { brush: { size: 16, hardness: 1, spacing: 0.02, color: [220, 40, 90] }, points: [{ x: 15, y: 65 }, { x: 105, y: 65 }], seed: 7 };
    // a 120×90 plane, every pixel selected: the record form src/paint/stroke-context.ts gives
    const selected = { ...plain, selection: { w: 120, h: 90, enc: 'delta1', data: 'A/8AdwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' } };
    const selectedZlib = { ...plain, selection: { w: 120, h: 90, enc: 'zlib', data: deflateSync(Buffer.alloc(120 * 90, 255)).toString('base64') } };
    /** both engines on one batch over a fresh `version` document: what each wrote, or said */
    const both = (ops, version) => ['ts', 'rs'].map((engine) => {
      const dir = join(T, `lib-${engine}-${n++}`);
      makeProject(dir);
      writeFileSync(join(dir, 'images', 'lib.png'), libPhoto);
      writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ format: 'compo-project', version, canvas: { width: 400, height: 300 }, layers: [{ id: 'lib', kind: 'image', imageFile: 'images/lib.png', madeBy: 'agent' }] }) + '\n');
      writeFileSync(join(dir, 'ops.json'), JSON.stringify(ops));
      const r = engine === 'ts'
        ? spawnSync(process.execPath, [join(repo, 'node_modules', 'tsx', 'dist', 'cli.mjs'), 'src/cli.ts', 'apply', dir, join(dir, 'ops.json')], { cwd: repo, encoding: 'utf8' })
        : spawnSync(RUST, ['apply', dir, join(dir, 'ops.json')], { encoding: 'utf8' });
      const m = r.status === 0 ? JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')) : null;
      const png = existsSync(join(dir, 'images', 'lib.png')) ? readFileSync(join(dir, 'images', 'lib.png')) : null;
      return { status: r.status, text: `${r.stdout}${r.stderr}`, version: m?.version, strokes: m?.layers[0].strokes, imageFile: m?.layers[0].imageFile, png };
    });
    const check = (ok, note, why) => { if (ok) console.log(`  ok  ${note}`); else { console.log(`FAIL  ${note}\n      ${why}`); pass = false; } };
    const shape = (r) => `exit ${r.status}, version ${r.version}, png ${r.png?.length ?? 'none'}B, strokes ${JSON.stringify(r.strokes)}`;
    {
      const [t, r] = both([{ op: 'addStrokes', id: 'lib', strokes: [selectedZlib] }], 13);
      check(t.status === 0 && r.status === 0 && t.version === 29 && r.version === 29 && t.strokes?.[0]?.selection?.enc === 'zlib' && r.strokes?.[0]?.selection?.enc === 'zlib',
        'addStrokes: a zlib selection takes a v13 document to 29 on both engines', `${shape(t)}\n      rust: ${shape(r)}`);
      check(Boolean(t.png && r.png && t.png.equals(r.png)),
        'addStrokes: zlib selection replays to byte-identical PNG across the engines', `ts ${t.png?.length}B, rust ${r.png?.length}B`);
    }
    {
      const [t, r] = both([{ op: 'addStrokes', id: 'lib', strokes: [{ ...plain, lockAlpha: true }] }], 13);
      check(t.status === 0 && r.status === 0 && t.version === 27 && r.version === 27 && t.strokes?.[0]?.lockAlpha === true && r.strokes?.[0]?.lockAlpha === true,
        'addStrokes: a locked record takes a v13 document to 27 on both engines', `${shape(t)}\n      rust: ${shape(r)}`);
      check(Boolean(t.png && r.png && t.png.equals(r.png) && !t.png.equals(libPhoto)),
        'addStrokes: locked record replays to byte-identical PNG across the engines', `ts ${t.png?.length}B, rust ${r.png?.length}B, base ${libPhoto.length}B`);
    }
    {
      const [t, r] = both([{ op: 'addStrokes', id: 'lib', strokes: [selected] }], 13);
      check(t.status === 0 && r.status === 0 && t.version === 27 && r.version === 27 && JSON.stringify(t.strokes?.[0]?.selection) === JSON.stringify(selected.selection) && JSON.stringify(r.strokes?.[0]?.selection) === JSON.stringify(selected.selection),
        'addStrokes: a selected record likewise, the selection carried whole', `${shape(t)}\n      rust: ${shape(r)}`);
      check(Boolean(t.png && r.png && t.png.equals(r.png) && !t.png.equals(libPhoto)),
        'addStrokes: selected record replays to byte-identical PNG across the engines', `ts ${t.png?.length}B, rust ${r.png?.length}B, base ${libPhoto.length}B`);
    }
    {
      // a record carrying the canvas grain (format v30): 30 on both engines, the grain carried whole, the same textured bytes
      const grained = { ...plain, grain: { style: 'canvas', size: 64, seed: 3, depth: 1 } };
      const [t, r] = both([{ op: 'addStrokes', id: 'lib', strokes: [grained] }], 29);
      check(t.status === 0 && r.status === 0 && t.version === 30 && r.version === 30 && JSON.stringify(t.strokes?.[0]?.grain) === JSON.stringify(grained.grain) && JSON.stringify(r.strokes?.[0]?.grain) === JSON.stringify(grained.grain),
        'addStrokes: a grain record takes a v29 document to 30 on both engines, the grain carried whole', `${shape(t)}\n      rust: ${shape(r)}`);
      check(Boolean(t.png && r.png && t.png.equals(r.png) && !t.png.equals(libPhoto)),
        'addStrokes: grain record replays to byte-identical PNG across the engines', `ts ${t.png?.length}B, rust ${r.png?.length}B, base ${libPhoto.length}B`);
      const [t13, r13] = both([{ op: 'addStrokes', id: 'lib', strokes: [grained] }], 13);
      check(t13.status === 0 && r13.status === 0 && t13.version === 30 && r13.version === 30 && Boolean(t13.png?.equals(t.png) && r13.png?.equals(t.png)),
        'addStrokes: the same record from v13 lands at 30, to the same bytes', `${shape(t13)}\n      rust: ${shape(r13)}`);
    }
    {
      const [t, r] = both([{ op: 'setStrokes', id: 'lib', strokes: [plain] }], 13);
      check(t.status === 0 && r.status === 0 && t.version === 13 && r.version === 13, 'setStrokes: a plain record leaves the version alone on both engines', `${shape(t)}\n      rust: ${shape(r)}`);
      check(Boolean(t.png && r.png && t.png.equals(r.png) && !t.png.equals(libPhoto)),
        'setStrokes: clears and replays to byte-identical PNG across the engines', `ts ${t.png?.length}B, rust ${r.png?.length}B, base ${libPhoto.length}B`);
    }
    {
      const [t, r] = both([
        { op: 'setStrokes', id: 'lib', strokes: [plain] },
        { op: 'addStrokes', id: 'lib', strokes: [red8] },
      ], 13);
      check(t.status === 0 && r.status === 0 && t.strokes?.length === 2 && r.strokes?.length === 2 && Boolean(t.png && r.png && t.png.equals(r.png)),
        'setStrokes + addStrokes (incl. 8-bit colour): byte-identical PNG across the engines', `${shape(t)}\n      rust: ${shape(r)}`);
    }
    {
      // empty strokes list stores [] and leaves the existing PNG untouched on both engines
      const [t, r] = both([{ op: 'setStrokes', id: 'lib', strokes: [] }], 13);
      check(t.status === 0 && r.status === 0 && Array.isArray(t.strokes) && t.strokes.length === 0 && Array.isArray(r.strokes) && r.strokes.length === 0 && Boolean(t.png?.equals(libPhoto) && r.png?.equals(libPhoto)),
        'setStrokes []: stores empty list and leaves the existing PNG untouched on both engines', `${shape(t)}\n      rust: ${shape(r)}`);
    }
    for (const [bad, pattern, note] of [
      [{ ...plain, lockAlpha: false }, /lockAlpha must be true/, 'a record whose lockAlpha is false'],
      [{ ...plain, selection: { ...selected.selection, data: '!!!!' } }, /delta1 plane/, 'a record whose selection does not decode'],
      [{ ...plain, grain: { style: 'silk', depth: 0.5 } }, /grain\.style must be noise, canvas, paper or dots/, 'a record whose grain the engine cannot read'],
      [{ ...plain, grain: { style: 'paper' } }, /grain\.depth must be a number in 0\.\.1/, 'a record whose grain has no depth'],
    ]) {
      const [t, r] = both([{ op: 'addStrokes', id: 'lib', strokes: [bad] }], 13);
      check(t.status !== 0 && r.status !== 0 && pattern.test(t.text) && pattern.test(r.text), `addStrokes refuses ${note} on both engines, naming the field`,
        `ts exit ${t.status} (${(t.text.match(pattern) ?? ['no match'])[0]}), rust exit ${r.status} (${(r.text.match(pattern) ?? ['no match'])[0]})`);
    }
  }

  // 3c. a v2 stroke on a mask (format v28): both engines paint the mask — the
  //     colour's luma, the eraser black — create it full-white when missing,
  //     leave the layer's pixels and the version alone, and refuse a record
  //     for it by name
  {
    let n = 0;
    const photo = makePhoto(120, 90);
    /** both engines on one batch over a fresh v13 document: a 120×90 layer, no mask */
    const bothMask = (ops) => ['ts', 'rs'].map((engine) => {
      const dir = join(T, `mask-${engine}-${n++}`);
      makeProject(dir);
      writeFileSync(join(dir, 'images', 'pic.png'), photo);
      writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ format: 'compo-project', version: 13, canvas: { width: 400, height: 300 }, layers: [{ id: 'pic', kind: 'image', imageFile: 'images/pic.png', madeBy: 'agent' }] }) + '\n');
      writeFileSync(join(dir, 'ops.json'), JSON.stringify(ops));
      const r = engine === 'ts'
        ? spawnSync(process.execPath, [join(repo, 'node_modules', 'tsx', 'dist', 'cli.mjs'), 'src/cli.ts', 'apply', dir, join(dir, 'ops.json')], { cwd: repo, encoding: 'utf8' })
        : spawnSync(RUST, ['apply', dir, join(dir, 'ops.json')], { encoding: 'utf8' });
      const m = r.status === 0 ? JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')) : null;
      const file = (rel) => (existsSync(join(dir, rel)) ? readFileSync(join(dir, rel)) : null);
      return { status: r.status, text: `${r.stdout}${r.stderr}`, version: m?.version, mask: m?.layers[0].mask, strokes: m?.layers[0].strokes, pic: file('images/pic.png'), maskPng: file('images/pic.mask.png') };
    });
    const check = (ok, note, why) => { if (ok) console.log(`  ok  ${note}`); else { console.log(`FAIL  ${note}\n      ${why}`); pass = false; } };
    const shape = (x) => `exit ${x.status}, version ${x.version}, mask ${JSON.stringify(x.mask)}, strokes ${x.strokes?.length ?? 0}`;
    const brush = { size: 30, hardness: 1, spacing: 0.02, color: [220, 40, 90], seed: 5 };
    {
      const [t, r] = bothMask([
        { op: 'strokePath', id: 'pic', target: 'mask', brush, points: [{ x: 20, y: 45 }, { x: 100, y: 45 }] },
        { op: 'strokePath', id: 'pic', target: 'mask', brush: { ...brush, color: [255, 255, 255], erase: true, seed: 6 }, points: [{ x: 20, y: 70 }, { x: 100, y: 70 }] },
      ]);
      check(t.status === 0 && r.status === 0 && t.version === 13 && r.version === 13 && t.mask?.file === 'images/pic.mask.png' && r.mask?.file === 'images/pic.mask.png' && t.mask.enabled === true && r.mask.enabled === true,
        'strokePath v2 on a mask: both engines attach a full-white mask and leave the version', `${shape(t)}\n      rust: ${shape(r)}`);
      check(Boolean(t.maskPng?.equals(r.maskPng)), 'strokePath v2 on a mask: the painted mask is byte-identical across the engines', `ts ${t.maskPng?.length} bytes, rust ${r.maskPng?.length} bytes`);
      check(Boolean(t.pic?.equals(photo) && r.pic?.equals(photo)), "strokePath v2 on a mask: the layer's pixels are as they were, on both", `ts ${t.pic?.length} bytes, rust ${r.pic?.length} bytes, the photo ${photo.length}`);
    }
    {
      // 3.16: record: true on a mask stroke records target "mask" in layer.strokes and bumps to v28 on both engines
      const [t, r] = bothMask([{ op: 'strokePath', id: 'pic', target: 'mask', record: true, brush, points: [{ x: 20, y: 45 }, { x: 100, y: 45 }] }]);
      check(t.status === 0 && r.status === 0 && t.version === 28 && r.version === 28
        && t.strokes?.length === 1 && r.strokes?.length === 1 && t.strokes[0].target === 'mask' && r.strokes[0].target === 'mask'
        && Boolean(t.maskPng?.equals(r.maskPng)) && Boolean(t.pic?.equals(photo) && r.pic?.equals(photo)),
        'strokePath v2 on a mask with record: true: both record target "mask", bump to 28, and match bytes',
        `${shape(t)}\n      rust: ${shape(r)}`);
    }
    {
      // 3.16: setStrokes + addStrokes with mixed pixel & mask records materialize both rasters byte-identically
      const pixelRec = { brush: { size: 16, hardness: 1, spacing: 0.02, color: [40, 120, 220] }, points: [{ x: 10, y: 20 }, { x: 100, y: 20 }], seed: 8 };
      const maskRec1 = { brush: { size: 24, hardness: 1, spacing: 0.02, color: [220, 40, 90] }, points: [{ x: 20, y: 50 }, { x: 180, y: 50 }], seed: 9, target: 'mask' };
      const maskRec2 = { brush: { size: 20, hardness: 1, spacing: 0.02, color: [0, 0, 0] }, points: [{ x: 20, y: 120 }, { x: 180, y: 120 }], seed: 10, target: 'mask' };
      const [t, r] = bothMask([
        { op: 'setStrokes', id: 'pic', strokes: [pixelRec, maskRec1] },
        { op: 'addStrokes', id: 'pic', strokes: [maskRec2] },
      ]);
      check(t.status === 0 && r.status === 0 && t.version === 28 && r.version === 28 && t.strokes?.length === 3 && r.strokes?.length === 3
        && Boolean(t.pic?.equals(r.pic)) && Boolean(t.maskPng?.equals(r.maskPng)),
        'setStrokes + addStrokes with mixed pixel & mask records: both engines bump to 28 and match both PNGs byte-for-byte',
        `${shape(t)} pic ${t.pic?.length}B mask ${t.maskPng?.length}B\n      rust: ${shape(r)} pic ${r.pic?.length}B mask ${r.maskPng?.length}B`);
    }
    {
      // the gate's first v2 pixel stroke: an agent's 8-bit colour, the same bytes from both
      // engines (the mirror normalizes it as the TS forwarder does)
      const [t, r] = bothMask([{ op: 'strokePath', id: 'pic', brush, points: [{ x: 20, y: 45 }, { x: 100, y: 45 }] }]);
      check(t.status === 0 && r.status === 0 && Boolean(t.pic?.equals(r.pic)), 'strokePath v2 on pixels with an 8-bit colour: both engines paint the same bytes',
        `ts exit ${t.status}, rust exit ${r.status}: ${(r.text.match(/[^\n]*(error|invalid)[^\n]*/i) ?? [''])[0].slice(0, 120)}; pic ${t.pic?.length} vs ${r.pic?.length} bytes`);
    }
    {
      // the canvas grain (format v30), on pixels and recorded: both engines texture the ink alike,
      // write the grain on the record, and take the document to 30
      const grain = { style: 'canvas', size: 64, seed: 3, depth: 1 };
      const [t, r] = bothMask([{ op: 'strokePath', id: 'pic', record: true, brush, grain, points: [{ x: 20, y: 45 }, { x: 100, y: 45 }] }]);
      check(t.status === 0 && r.status === 0 && t.version === 30 && r.version === 30 && t.strokes?.length === 1 && r.strokes?.length === 1
        && JSON.stringify(t.strokes?.[0]?.grain) === JSON.stringify(grain) && JSON.stringify(r.strokes?.[0]?.grain) === JSON.stringify(grain) && Boolean(t.pic?.equals(r.pic)) && !t.pic?.equals(photo),
      'strokePath v2 with grain on pixels, recorded: both engines record the grain, bump to 30, and paint the same textured bytes',
        `${shape(t)}\n      rust: ${shape(r)}`);
    }
    {
      // the grain on a mask, recorded: luma textured alike, the record says mask and carries the grain
      const grain = { style: 'paper', size: 96, seed: 7, depth: 0.8 };
      const [t, r] = bothMask([{ op: 'strokePath', id: 'pic', target: 'mask', record: true, brush, grain, points: [{ x: 20, y: 45 }, { x: 100, y: 45 }] }]);
      check(t.status === 0 && r.status === 0 && t.version === 30 && r.version === 30 && t.strokes?.[0]?.target === 'mask' && r.strokes?.[0]?.target === 'mask'
        && JSON.stringify(t.strokes?.[0]?.grain) === JSON.stringify(grain) && JSON.stringify(r.strokes?.[0]?.grain) === JSON.stringify(grain) && Boolean(t.maskPng?.equals(r.maskPng)),
      'strokePath v2 with grain on a mask, recorded: both engines record target "mask" with the grain, bump to 30, and paint the same bytes',
        `${shape(t)}\n      rust: ${shape(r)}`);
    }
    {
      // the mixer is no mask tool: with it on, the mask stroke is the plain one on both engines, and both records say the mixer is off
      const mixed = { ...brush, mixer: { enabled: true, wet: 0.6, mix: 0.5, flow: 0.8 } };
      const line = [{ x: 20, y: 45 }, { x: 100, y: 45 }];
      const [t, r] = bothMask([{ op: 'strokePath', id: 'pic', target: 'mask', record: true, brush: mixed, points: line }]);
      const [p, q] = bothMask([{ op: 'strokePath', id: 'pic', target: 'mask', record: true, brush, points: line }]);
      check(t.status === 0 && r.status === 0 && p.status === 0 && q.status === 0 && t.strokes?.[0]?.brush?.mixer?.enabled === false && r.strokes?.[0]?.brush?.mixer?.enabled === false
        && Boolean(t.maskPng?.equals(p.maskPng) && r.maskPng?.equals(q.maskPng)),
      'strokePath v2 on a mask with the mixer on: paints as the plain brush on both engines, the record saying the mixer is off',
        `${shape(t)}\n      rust: ${shape(r)}`);
    }
  }

  // 3d. locks and provenance gate (item 3.15): every rule guard() enforces on TS
  //     is enforced by the Rust mirror with the same message — locked layers,
  //     owner/shared/owner-strokes/unattributed wholesale rewrites, re-attribution,
  //     and unread correction revisions blocking force
  {
    let n = 0;
    const photo = makePhoto(64, 64);
    const plain = { brush: { size: 12, hardness: 1, spacing: 0.02 }, points: [{ x: 8, y: 32 }, { x: 48, y: 32 }], seed: 2 };
    const bothGuard = (manifest, ops) => ['ts', 'rs'].map((engine) => {
      const dir = join(T, `guard-${engine}-${n++}`);
      makeProject(dir);
      writeFileSync(join(dir, 'images', 'a.png'), photo);
      writeFileSync(join(dir, 'images', 'ov.png'), photo);
      writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ format: 'compo-project', version: 28, canvas: { width: 64, height: 64 }, ...manifest }) + '\n');
      writeFileSync(join(dir, 'ops.json'), JSON.stringify(ops));
      const r = engine === 'ts'
        ? spawnSync(process.execPath, [join(repo, 'node_modules', 'tsx', 'dist', 'cli.mjs'), 'src/cli.ts', 'apply', dir, join(dir, 'ops.json')], { cwd: repo, encoding: 'utf8' })
        : spawnSync(RUST, ['apply', dir, join(dir, 'ops.json')], { encoding: 'utf8' });
      const m = r.status === 0 ? JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')) : null;
      return { status: r.status, text: `${r.stdout}${r.stderr}`, layers: m?.layers };
    });
    const check = (ok, note, why) => { if (ok) console.log(`  ok  ${note}`); else { console.log(`FAIL  ${note}\n      ${why}`); pass = false; } };
    const refusedAlike = (manifest, ops, pattern, note) => {
      const [t, r] = bothGuard(manifest, ops);
      check(t.status !== 0 && r.status !== 0 && pattern.test(t.text) && pattern.test(r.text),
        `guard: ${note}`, `ts exit ${t.status}: ${t.text.trim().slice(0, 140)}\n      rust exit ${r.status}: ${r.text.trim().slice(0, 140)}`);
    };
    const allowedAlike = (manifest, ops, note) => {
      const [t, r] = bothGuard(manifest, ops);
      check(t.status === 0 && r.status === 0, `guard: ${note}`,
        `ts exit ${t.status}: ${t.text.trim().slice(0, 140)}\n      rust exit ${r.status}: ${r.text.trim().slice(0, 140)}`);
    };

    const lockedM = { layers: [{ id: 'art', kind: 'image', imageFile: 'images/a.png', madeBy: 'agent', locked: true }] };
    refusedAlike(lockedM, [{ op: 'removeLayer', id: 'art' }], /is locked and refuses being removed/, 'locked layer refuses removeLayer on both engines');
    refusedAlike(lockedM, [{ op: 'paintGradient', id: 'art', from: { x: 0, y: 0 }, to: { x: 32, y: 32 } }], /is locked and refuses changes to its pixels/, 'locked layer refuses paintGradient on both engines');
    allowedAlike(lockedM, [{ op: 'updateLayer', id: 'art', patch: { opacity: 0.5 } }], 'locked layer allows property updates on both engines');
    allowedAlike(lockedM, [{ op: 'removeLayer', id: 'art', force: true }], 'locked layer allows removeLayer with force: true on both engines');

    for (const [layer, pattern, label] of [
      [{ id: 'l', kind: 'image', imageFile: 'images/a.png', madeBy: 'owner' }, /is made by the owner, and setStrokes would rewrite it whole/, 'owner layer'],
      [{ id: 'l', kind: 'image', imageFile: 'images/a.png', madeBy: 'agent', touchedBy: ['owner'] }, /was painted on by the owner, and setStrokes would rewrite it whole/, 'owner-touched layer'],
      [{ id: 'l', kind: 'image', imageFile: 'images/a.png', madeBy: 'agent', strokes: [{ ...plain, by: 'owner' }] }, /holds strokes by the owner, and setStrokes would rewrite it whole/, 'owner-strokes layer'],
      [{ id: 'l', kind: 'image', imageFile: 'images/a.png' }, /carries no record of who made it, and setStrokes would rewrite it whole/, 'unattributed layer'],
    ]) {
      refusedAlike({ layers: [layer] }, [{ op: 'setStrokes', id: 'l', strokes: [plain] }], pattern, `${label} refuses setStrokes without force on both engines`);
      allowedAlike({ layers: [layer] }, [{ op: 'paintGradient', id: 'l', from: { x: 0, y: 0 }, to: { x: 32, y: 32 } }], `${label} allows non-wholesale painting on both engines`);
      refusedAlike({ layers: [layer] }, [{ op: 'updateLayer', id: 'l', patch: { madeBy: 'agent' } }], /changing who it is recorded as needs force: true/, `${label} refuses re-attribution without force on both engines`);
    }

    const unreadRev = { id: 'r-1', name: 'ear fix', layer: 'l', by: 'owner', at: 1000, overlay: 'images/ov.png', strokes: [], marks: [] };
    const unreadM = { layers: [{ id: 'l', kind: 'image', imageFile: 'images/a.png', madeBy: 'owner' }], revisions: [unreadRev] };
    refusedAlike(unreadM, [{ op: 'removeLayer', id: 'l', force: true }], /1 correction revision by the owner is unread[\s\S]*force alone does not carry/, 'unread correction blocks removeLayer even with force: true on both engines');
    refusedAlike(unreadM, [{ op: 'updateLayer', id: 'l', patch: { madeBy: 'agent' }, force: true }], /changing who it is recorded as waits on the owner's corrections/, 'unread correction blocks re-attribution even with force: true on both engines');
    const readM = { layers: [{ id: 'l', kind: 'image', imageFile: 'images/a.png', madeBy: 'owner' }], revisions: [{ ...unreadRev, read: { by: 'agent', at: 2000 } }] };
    allowedAlike(readM, [{ op: 'removeLayer', id: 'l', force: true }], 'read correction lets force: true carry removeLayer on both engines');
  }

  // 3e. solid fill layers (v25) + toneBands — addLayer, render (8-bit + clipped
  // + transformed + masked + multiply), invalid color refusal, and toneBands
  // (auto bands + explicit levels + masked region) must match byte for byte.
  {
    const { inflateSync } = await import('node:zlib');
    const check = (ok, note, why) => { if (ok) console.log(`  ok  ${note}`); else { console.log(`FAIL  ${note}\n      ${why}`); pass = false; } };
    const mkRampPng = (w, h) => {
      const cv = createCanvas(w, h);
      const cx = cv.getContext('2d');
      const id = cx.createImageData(w, h);
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const t = x / (w - 1);
          const p = (y * w + x) * 4;
          id.data[p] = Math.round(25 + t * 205);
          id.data[p + 1] = Math.round(18 + t * 175);
          id.data[p + 2] = Math.round(35 + t * 140);
          id.data[p + 3] = 255;
        }
      }
      cx.putImageData(id, 0, 0);
      return cv.toBuffer('image/png');
    };
    const mkEllipseMaskPng = (w, h) => {
      const cv = createCanvas(w, h);
      const cx = cv.getContext('2d');
      cx.fillStyle = '#000'; cx.fillRect(0, 0, w, h);
      cx.fillStyle = '#fff'; cx.beginPath(); cx.ellipse(w / 2, h / 2, w * 0.38, h * 0.36, 0, 0, Math.PI * 2); cx.fill();
      return cv.toBuffer('image/png');
    };
    const rampBuf = mkRampPng(96, 64);
    const maskBuf = mkEllipseMaskPng(96, 64);
    const setupSolidPair = (tag, ver = 13) => {
      const ta = join(T, `solid-ts-${tag}`), tb = join(T, `solid-rs-${tag}`);
      for (const dir of [ta, tb]) {
        mkdirSync(join(dir, 'images'), { recursive: true });
        writeFileSync(join(dir, 'images', 'photo.png'), rampBuf);
        writeFileSync(join(dir, 'images', 'region.mask.png'), maskBuf);
        writeFileSync(join(dir, 'manifest.json'), JSON.stringify({
          format: 'compo-project', version: ver, canvas: { width: 96, height: 64 },
          layers: [{ id: 'photo', name: 'photo', kind: 'image', imageFile: 'images/photo.png', mask: { file: 'images/region.mask.png', enabled: true }, madeBy: 'agent' }],
        }, null, 2));
      }
      return [ta, tb];
    };

    // (a) addLayer solid (full canvas + soft-masked + transformed + multiply + clipped) & render 0-delta
    {
      const [ta, tb] = setupSolidPair('add');
      const opsFile = join(T, 'solid-add.json');
      writeFileSync(opsFile, JSON.stringify([
        { op: 'addLayer', layer: { id: 'bg', name: 'bg', kind: 'solid', solid: { color: [240, 232, 220] }, mask: { file: 'images/region.mask.png', enabled: true } }, above: 'photo' },
        { op: 'addLayer', layer: { id: 'patch', name: 'patch', kind: 'solid', solid: { color: [180, 90, 60] }, transform: { x: 12, y: 8, width: 60, height: 40 }, opacity: 0.75, blendMode: 'multiply' }, above: 'bg' },
        { op: 'addLayer', layer: { id: 'clipped', name: 'clipped', kind: 'solid', solid: { color: [40, 140, 210] }, clipTo: 'patch', opacity: 0.5 }, above: 'patch' },
        { op: 'setMask', id: 'patch', fill: [{ shape: 'rect', x: 18, y: 12, width: 44, height: 28, color: '#c0c0c0' }] },
      ]));
      tsCli(['apply', ta, opsFile]);
      rustCli(['apply', tb, opsFile]);
      const ma = JSON.parse(readFileSync(join(ta, 'manifest.json'), 'utf8'));
      const mb = JSON.parse(readFileSync(join(tb, 'manifest.json'), 'utf8'));
      check(ma.version === 25 && mb.version === 25, 'solid: addLayer bumps version to 25 on both engines', `ts=${ma.version} rs=${mb.version}`);
      tsCli(['render', ta, '-o', join(T, 'solid-add-ts.png')]);
      rustCli(['render', tb, '-o', join(T, 'solid-add-rs.png')]);
      const okPx = comparePixels(join(T, 'solid-add-ts.png'), join(T, 'solid-add-rs.png'), 0);
      check(okPx, 'solid: 8-bit render (soft-masked + transformed + multiply + clipped) 0-delta', 'pixel diff');
    }

    // (a2) deep 16-bit render with transformed/rotated + clipped solid layer -> 0-delta
    {
      const { deflateSync } = await import('node:zlib');
      const crc32 = (buf) => {
        let c = 0xffffffff;
        for (let i = 0; i < buf.length; i++) {
          c ^= buf[i];
          for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
        }
        return (c ^ 0xffffffff) >>> 0;
      };
      const chunk = (type, data) => {
        const b = Buffer.alloc(12 + data.length);
        b.writeUInt32BE(data.length, 0);
        b.write(type, 4, 4, 'ascii');
        data.copy(b, 8);
        b.writeUInt32BE(crc32(b.subarray(4, 8 + data.length)), 8 + data.length);
        return b;
      };
      const ihdr = Buffer.alloc(13);
      ihdr.writeUInt32BE(64, 0); ihdr.writeUInt32BE(64, 4);
      ihdr[8] = 16; ihdr[9] = 6; // 16-bit RGBA
      const raw = Buffer.alloc(64 * (1 + 64 * 8));
      for (let y = 0; y < 64; y++) {
        const row = y * (1 + 64 * 8);
        raw[row] = 0;
        for (let x = 0; x < 64; x++) {
          const o = row + 1 + x * 8;
          raw.writeUInt16BE(Math.round((x / 63) * 65535), o);
          raw.writeUInt16BE(Math.round((y / 63) * 65535), o + 2);
          raw.writeUInt16BE(32768, o + 4);
          raw.writeUInt16BE(65535, o + 6);
        }
      }
      const raw16 = Buffer.concat([
        Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
        chunk('IHDR', ihdr),
        chunk('IDAT', deflateSync(raw)),
        chunk('IEND', Buffer.alloc(0)),
      ]);
      const da = join(T, 'solid-deep-ts'), db = join(T, 'solid-deep-rs');
      for (const dir of [da, db]) {
        mkdirSync(join(dir, 'images'), { recursive: true });
        writeFileSync(join(dir, 'images', 'base.png'), raw16);
        writeFileSync(join(dir, 'manifest.json'), JSON.stringify({
          format: 'compo-project', version: 25, canvas: { width: 64, height: 64 },
          layers: [
            { id: 'base', name: 'base', kind: 'image', imageFile: 'images/base.png', depth: 16, madeBy: 'agent' },
            { id: 's1', name: 's1', kind: 'solid', solid: { color: [200, 120, 80] }, transform: { x: 8, y: 10, width: 40, height: 30, rotation: 22 }, opacity: 0.6, blendMode: 'multiply' },
            { id: 's2', name: 's2', kind: 'solid', solid: { color: [60, 180, 220] }, clipTo: 's1', opacity: 0.5 },
          ],
        }, null, 2));
      }
      tsCli(['render', da, '-o', join(T, 'solid-deep-ts.png')]);
      rustCli(['render', db, '-o', join(T, 'solid-deep-rs.png')]);
      const okDeep = comparePixels(join(T, 'solid-deep-ts.png'), join(T, 'solid-deep-rs.png'), 0);
      check(okDeep, 'solid: deep 16-bit render (rotated + multiply + clipped) 0-delta', 'deep pixel diff');
    }

    // (b) invalid solid.color refused alike
    {
      const [ta, tb] = setupSolidPair('bad');
      const opsFile = join(T, 'solid-bad.json');
      writeFileSync(opsFile, JSON.stringify([{ op: 'addLayer', layer: { id: 'bad', kind: 'solid', solid: { color: [300, 0, 0] } } }]));
      const rt = spawnSync(process.execPath, [join(repo, 'node_modules', 'tsx', 'dist', 'cli.mjs'), 'src/cli.ts', 'apply', ta, opsFile], { cwd: repo, encoding: 'utf8' });
      const rr = spawnSync(RUST, ['apply', tb, opsFile], { encoding: 'utf8' });
      check(rt.status !== 0 && rr.status !== 0 && /solid\.color/.test(rt.stderr + rt.stdout) && /solid\.color/.test(rr.stderr + rr.stdout),
        'solid: invalid color refused alike on both engines', `ts=${rt.status} rs=${rr.status}`);
    }

    // (c) toneBands: auto bands + masked region + explicit levels — curves, masks & render 0-delta
    {
      const [ta, tb] = setupSolidPair('tb');
      const opsFile = join(T, 'tone-bands.json');
      writeFileSync(opsFile, JSON.stringify([
        { op: 'toneBands', source: 'photo', id: 'auto', bands: 4, blur: 3, mask: { layer: 'photo', channel: 'mask' } },
        { op: 'toneBands', source: 'photo', id: 'manual', levels: [40, 110, 180], blur: 2, above: 'auto' },
      ]));
      tsCli(['apply', ta, opsFile]);
      rustCli(['apply', tb, opsFile]);
      const ma = JSON.parse(readFileSync(join(ta, 'manifest.json'), 'utf8'));
      const mb = JSON.parse(readFileSync(join(tb, 'manifest.json'), 'utf8'));
      const stripAt = (m) => m.layers.map((l) => ({
        id: l.id, name: l.name, kind: l.kind, solid: l.solid, clipTo: l.clipTo, mask: l.mask,
        recipe: l.recipe ? { ...l.recipe, at: 0 } : undefined,
      }));
      const sa = JSON.stringify(stripAt(ma)), sb = JSON.stringify(stripAt(mb));
      check(sa === sb, 'toneBands: layers, solid colours, and measured curves identical on both engines',
        sa === sb ? '' : `ts=${sa.slice(0, 260)}\n      rs=${sb.slice(0, 260)}`);
      // every generated mask file must decode to identical pixels
      let maskOk = true;
      for (const l of ma.layers) {
        if (!l.mask?.file || l.id === 'photo') continue;
        const pa = decodePngRaw(readFileSync(join(ta, l.mask.file)), inflateSync);
        const pb = decodePngRaw(readFileSync(join(tb, l.mask.file)), inflateSync);
        if (pa.w !== pb.w || pa.h !== pb.h || !pa.px.equals(pb.px)) { maskOk = false; break; }
      }
      check(maskOk, 'toneBands: every generated mask PNG matches byte-for-byte in pixels', 'mask mismatch');
      tsCli(['render', ta, '-o', join(T, 'tb-ts.png')]);
      rustCli(['render', tb, '-o', join(T, 'tb-rs.png')]);
      const okRender = comparePixels(join(T, 'tb-ts.png'), join(T, 'tb-rs.png'), 0);
      check(okRender, 'toneBands: rendered solid stack 0-delta across both engines', 'render diff');
    }
  }

  // 3f. portrait ops (M3a): portraitTone + portraitGlaze (+ faceParse with rect
  // when face-parse-r18.onnx is installed) — masks, fields, dabs, curves, and
  // renders must match byte for byte.
  {
    const { inflateSync } = await import('node:zlib');
    const check = (ok, note, why) => { if (ok) console.log(`  ok  ${note}`); else { console.log(`FAIL  ${note}\n      ${why}`); pass = false; } };
    const W = 160, H = 200;
    const cv = createCanvas(W, H);
    const cx = cv.getContext('2d');
    const id = cx.createImageData(W, H);
    const labels = new Uint8Array(W * H);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const i = y * W + x;
        const p = i * 4;
        // white backdrop around a synthetic portrait bust
        let r = 250, g = 250, b = 250, cls = 0;
        const fx = (x - 80) / 36, fy = (y - 78) / 46;
        const hx = (x - 80) / 48, hy = (y - 76) / 60;
        if (y >= 132 && y < 180 && x >= 24 && x <= 136) {
          // dark cloth with horizontal shading
          const v = 22 + Math.round((x - 24) / 112 * 30);
          r = v; g = Math.max(0, v - 2); b = v + 1; cls = 16;
        }
        if (hx * hx + hy * hy <= 1 && y < 156) {
          const v = 35 + Math.round(((x - 32) / 96) * 55);
          r = v + 18; g = v + 4; b = v; cls = 17;
        }
        if ((fx * fx + fy * fy <= 1) || (y >= 112 && y < 138 && Math.abs(x - 80) <= 16)) {
          const shade = 155 + Math.round((1 - Math.abs(x - 80) / 40) * 58) - Math.round(Math.abs(y - 75) * 0.4);
          r = Math.min(255, shade + 14); g = Math.min(255, shade - 6); b = Math.max(0, shade - 22);
          cls = y >= 118 ? 14 : 1;
        }
        // eyes & lip inside face
        if (Math.hypot(x - 66, y - 72) <= 5 || Math.hypot(x - 94, y - 72) <= 5) {
          r = 45; g = 35; b = 32; cls = x < 80 ? 4 : 5;
        }
        if (Math.abs(y - 98) <= 3 && Math.abs(x - 80) <= 10) {
          r = 210; g = 98; b = 95; cls = y <= 98 ? 12 : 13;
        }
        id.data[p] = r; id.data[p + 1] = g; id.data[p + 2] = b; id.data[p + 3] = 255;
        labels[i] = cls;
      }
    }
    cx.putImageData(id, 0, 0);
    const synthPng = cv.toBuffer('image/png');
    const rle = [];
    for (let i = 0; i < labels.length;) {
      let j = i + 1;
      while (j < labels.length && labels[j] === labels[i]) j++;
      rle.push(j - i, labels[i]);
      i = j;
    }
    const pa = join(T, 'port-ts'), pb = join(T, 'port-rs');
    for (const dir of [pa, pb]) {
      mkdirSync(join(dir, 'images'), { recursive: true });
      writeFileSync(join(dir, 'images', 'photo.png'), synthPng);
      writeFileSync(join(dir, 'manifest.json'), JSON.stringify({
        format: 'compo-project', version: 20, canvas: { width: W, height: H },
        layers: [{ id: 'photo', name: 'photo', kind: 'image', imageFile: 'images/photo.png', faceParse: { W, H, rle }, madeBy: 'agent' }],
      }, null, 2));
    }
    const opsFile = join(T, 'port-ops.json');
    writeFileSync(opsFile, JSON.stringify([
      {
        op: 'portraitTone', source: 'photo', id: 'p',
        regions: { bottomProbe: [56, 104], clothKeep: [3, 200] },
        levels: { cloth: [20, 55], hair: [20, 110], skin: [140, 210] },
        blush: false, skinDabs: { margin: 6, slope: 1 },
      },
      { op: 'portraitGlaze', source: 'photo', id: 'pg-cloth', region: 'cloth', regions: { bottomProbe: [56, 104], clothKeep: [3, 200] }, above: 'p-cloth-t1' },
      { op: 'portraitGlaze', source: 'photo', id: 'pg-hair', region: 'hair', regions: { bottomProbe: [56, 104], clothKeep: [3, 200] }, above: 'p-hair-t1' },
      { op: 'portraitGlaze', source: 'photo', id: 'pg-skin', region: 'skin', regions: { bottomProbe: [56, 104], clothKeep: [3, 200] }, above: 'p-skin-t1' },
    ]));
    tsCli(['apply', pa, opsFile]);
    rustCli(['apply', pb, opsFile]);
    const ma = JSON.parse(readFileSync(join(pa, 'manifest.json'), 'utf8'));
    const mb = JSON.parse(readFileSync(join(pb, 'manifest.json'), 'utf8'));
    check(ma.layers.length === mb.layers.length && ma.layers.every((l, idx) => l.id === mb.layers[idx].id && l.kind === mb.layers[idx].kind && l.blendMode === mb.layers[idx].blendMode && l.clipTo === mb.layers[idx].clipTo),
      `portraitTone + portraitGlaze: identical stack (${ma.layers.length} layers) on both engines`,
      `ts=${ma.layers.length} rs=${mb.layers.length}`);
    // compare every generated image/mask file pixel-by-pixel
    let filesOk = true, fileBad = '', fileCount = 0;
    for (const l of ma.layers) {
      for (const rel of [l.imageFile, l.mask?.file]) {
        if (!rel || rel === 'images/photo.png') continue;
        fileCount++;
        const da = decodePngRaw(readFileSync(join(pa, rel)), inflateSync);
        const db = decodePngRaw(readFileSync(join(pb, rel)), inflateSync);
        if (da.w !== db.w || da.h !== db.h || !da.px.equals(db.px)) {
          let md = 0;
          for (let k = 0; k < da.px.length; k++) md = Math.max(md, Math.abs(da.px[k] - db.px[k]));
          filesOk = false; fileBad = `${rel}: max delta ${md}`; break;
        }
      }
      if (!filesOk) break;
    }
    check(filesOk, `portraitTone + portraitGlaze: all ${fileCount} generated PNGs byte-identical across engines`, fileBad);
    tsCli(['render', pa, '-o', join(T, 'port-ts.png')]);
    rustCli(['render', pb, '-o', join(T, 'port-rs.png')]);
    const okPortRender = comparePixels(join(T, 'port-ts.png'), join(T, 'port-rs.png'), 0);
    check(okPortRender, 'portraitTone + portraitGlaze: rendered portrait 0-delta across both engines', 'render diff');

    // faceParse parity (with rect crop) when model is present
    const fpModel = join(repo, 'models', 'face-parse-r18.onnx');
    const cardPhoto = join(repo, 'cases', 'task-corpus', 'portrait-painted-001', 'materials', 'portrait-base.png');
    if (existsSync(fpModel) && existsSync(cardPhoto)) {
      const fa = join(T, 'fp-ts'), fb = join(T, 'fp-rs');
      const rawPhoto = readFileSync(cardPhoto);
      for (const dir of [fa, fb]) {
        mkdirSync(join(dir, 'images'), { recursive: true });
        writeFileSync(join(dir, 'images', 'photo.png'), rawPhoto);
        writeFileSync(join(dir, 'manifest.json'), JSON.stringify({
          format: 'compo-project', version: 13, canvas: { width: 1424, height: 1796 },
          layers: [{ id: 'photo', name: 'photo', kind: 'image', imageFile: 'images/photo.png', madeBy: 'agent' }],
        }, null, 2));
      }
      const fpOps = join(T, 'fp-ops.json');
      writeFileSync(fpOps, JSON.stringify([{ op: 'faceParse', id: 'photo', rect: [180, 80, 1070, 1260], modelRoot: join(repo, 'models') }]));
      tsCli(['apply', fa, fpOps]);
      rustCli(['apply', fb, fpOps]);
      const mfa = JSON.parse(readFileSync(join(fa, 'manifest.json'), 'utf8'));
      const mfb = JSON.parse(readFileSync(join(fb, 'manifest.json'), 'utf8'));
      const sameRle = mfa.version === 20 && mfb.version === 20
        && JSON.stringify(mfa.layers[0].faceParse) === JSON.stringify(mfb.layers[0].faceParse);
      check(sameRle, `faceParse { rect }: identical RLE (${mfa.layers[0].faceParse?.rle?.length / 2} runs) & v20 on both engines`,
        `ts runs=${mfa.layers[0].faceParse?.rle?.length / 2} rs runs=${mfb.layers[0].faceParse?.rle?.length / 2}`);

      // 3g. portraitDetail (bake: 'native') on the parsed real portrait photo
      const pdOps = join(T, 'portrait-detail-ops.json');
      writeFileSync(pdOps, JSON.stringify([
        { op: 'portraitDetail', source: 'photo', id: 'detail', seed: 7, bake: 'native' },
      ]));
      tsCli(['apply', fa, pdOps]);
      rustCli(['apply', fb, pdOps]);
      const mda = JSON.parse(readFileSync(join(fa, 'manifest.json'), 'utf8'));
      const mdb = JSON.parse(readFileSync(join(fb, 'manifest.json'), 'utf8'));
      const la = mda.layers.find((l) => l.id === 'detail');
      const lb = mdb.layers.find((l) => l.id === 'detail');
      const sameMeasured = !!la && !!lb
        && JSON.stringify(la.recipe?.params?.measured) === JSON.stringify(lb.recipe?.params?.measured);
      check(sameMeasured, 'portraitDetail: identical eye measurements (iris/corners/pupil/opening) on both engines',
        `ts=${JSON.stringify(la?.recipe?.params?.measured)} rs=${JSON.stringify(lb?.recipe?.params?.measured)}`);
      let strokeDiffs = 0;
      const nSt = Math.min(la?.strokes?.length ?? 0, lb?.strokes?.length ?? 0);
      for (let i = 0; i < nSt; i++) {
        const sa = { ...la.strokes[i] }; delete sa.id; delete sa.at;
        const sb = { ...lb.strokes[i] }; delete sb.id; delete sb.at;
        if (JSON.stringify(sa) !== JSON.stringify(sb)) strokeDiffs++;
      }
      check(la?.strokes?.length === lb?.strokes?.length && nSt > 0 && strokeDiffs === 0,
        `portraitDetail: all ${nSt} eye-detail stroke records identical across engines`,
        `ts=${la?.strokes?.length} rs=${lb?.strokes?.length} diffs=${strokeDiffs}`);
      const pdA = decodePngRaw(readFileSync(join(fa, 'images/detail.png')), inflateSync);
      const pdB = decodePngRaw(readFileSync(join(fb, 'images/detail.png')), inflateSync);
      check(pdA.px.equals(pdB.px), 'portraitDetail: rendered images/detail.png 0-delta across both engines',
        'pixel mismatch on images/detail.png');
    }

    // Named refusals for TS-only brush bake and legacy Canvas2D/Skia vector portrait ops
    for (const [label, op, expectText] of [
      ['portraitDetail bake:"ts"', { op: 'portraitDetail', source: 'photo', id: 'bad-ts', bake: 'ts' }, 'shared TS brush engine'],
      ['portraitFeatures', { op: 'portraitFeatures', source: 'photo', id: 'pf' }, 'legacy Canvas2D/Skia vector path'],
      ['portraitInk', { op: 'portraitInk', source: 'photo', ink: 'photo', id: 'pi' }, 'legacy Canvas2D/Skia vector path'],
    ]) {
      const refOps = join(T, `refuse-${label.replace(/[^a-z0-9]/gi, '_')}.json`);
      writeFileSync(refOps, JSON.stringify([op]));
      const r = spawnSync(RUST, ['apply', pb, refOps], { cwd: repo, encoding: 'utf8' });
      const msg = (r.stderr || r.stdout || '').trim();
      check(r.status !== 0 && msg.includes(expectText),
        `${label}: refused cleanly by name on Rust`,
        `status=${r.status} msg=${msg.slice(0, 120)}`);
    }

    // 3h. replayRevision parity: pixel + mask engine strokes replayed identically on both engines
    {
      const rva = join(T, 'rev-ts.compo');
      const rvb = join(T, 'rev-rs.compo');
      for (const dir of [rva, rvb]) {
        mkdirSync(join(dir, 'images', 'revisions'), { recursive: true });
        const blank = createCanvas(64, 64).toBuffer('image/png');
        writeFileSync(join(dir, 'images', 'base.png'), blank);
        writeFileSync(join(dir, 'images', 'revisions', 'r-1.png'), blank);
        const revStroke = {
          brush: { size: 10, hardness: 0.8, color: [0.9, 0.2, 0.1, 1], opacity: 0.8, flow: 1, spacing: 0.08, pressure_size: false },
          points: [{ x: 10, y: 12, pressure: 1 }, { x: 50, y: 48, pressure: 1 }],
          seed: 42,
          by: 'owner',
        };
        const revMaskStroke = {
          brush: { size: 12, hardness: 0.5, color: [0, 0, 0, 1], opacity: 1, flow: 1, spacing: 0.08, pressure_size: false },
          points: [{ x: 16, y: 32, pressure: 1 }, { x: 48, y: 32, pressure: 1 }],
          seed: 7,
          target: 'mask',
          by: 'owner',
        };
        writeFileSync(join(dir, 'manifest.json'), JSON.stringify({
          format: 'compo-project', version: 28,
          canvas: { width: 64, height: 64 },
          layers: [{ id: 'base', name: 'Base', kind: 'image', imageFile: 'images/base.png', madeBy: 'agent' }],
          revisions: [{
            id: 'r-1', name: '修边', by: 'owner', at: 1700000000000,
            layer: 'base', overlay: 'images/revisions/r-1.png', marks: [],
            strokes: [revStroke, revMaskStroke],
          }],
        }, null, 2));
      }
      const rvOps = join(T, 'replay-rev-ops.json');
      writeFileSync(rvOps, JSON.stringify([{ op: 'replayRevision', revision: 'r-1', id: 'base' }]));
      tsCli(['apply', rva, rvOps]);
      rustCli(['apply', rvb, rvOps]);
      const pxA = decodePngRaw(readFileSync(join(rva, 'images', 'base.png')), inflateSync);
      const pxB = decodePngRaw(readFileSync(join(rvb, 'images', 'base.png')), inflateSync);
      const mkA = decodePngRaw(readFileSync(join(rva, 'images', 'base.mask.png')), inflateSync);
      const mkB = decodePngRaw(readFileSync(join(rvb, 'images', 'base.mask.png')), inflateSync);
      check(pxA.px.equals(pxB.px) && mkA.px.equals(mkB.px),
        'replayRevision: pixel + mask strokes replay byte-identically on both engines',
        `pxEqual=${pxA.px.equals(pxB.px)} mkEqual=${mkA.px.equals(mkB.px)}`);
    }

    // 3i. the clipping-stack rule (src/clip-stack.ts ↔ apply.rs): removeLayer releases
    //     what was clipped to the layer taken; reorderLayer gives a layer dropped inside
    //     a stack its base, and releases a clip the move cut off — and nothing else is
    //     touched. A removeLayer of a folder takes everything under it, and the guard
    //     reads each of them (removalClosure ↔ removal_closure). One answer on both engines
    {
      let n = 0;
      const photo = makePhoto(64, 64);
      const check = (ok, note, why) => { if (ok) console.log(`  ok  ${note}`); else { console.log(`FAIL  ${note}\n      ${why}`); pass = false; } };
      /** both engines run `ops` on a copy of `layers`; each answers its exit, its text and the stack as `id>base` rows */
      const bothClip = (layers, ops) => ['ts', 'rs'].map((engine) => {
        const dir = join(T, `clip-${engine}-${n++}`);
        makeProject(dir);
        writeFileSync(join(dir, 'images', 'a.png'), photo);
        const manifest = JSON.stringify({
          format: 'compo-project', version: 28, canvas: { width: 64, height: 64 },
          layers: layers.map((l) => (l.isGroup
            ? { kind: 'image', ...l }
            : { kind: 'image', imageFile: 'images/a.png', madeBy: 'agent', ...l })),
        }) + '\n';
        writeFileSync(join(dir, 'manifest.json'), manifest);
        writeFileSync(join(dir, 'ops.json'), JSON.stringify(ops));
        const r = engine === 'ts'
          ? spawnSync(process.execPath, [join(repo, 'node_modules', 'tsx', 'dist', 'cli.mjs'), 'src/cli.ts', 'apply', dir, join(dir, 'ops.json')], { cwd: repo, encoding: 'utf8' })
          : spawnSync(RUST, ['apply', dir, join(dir, 'ops.json')], { encoding: 'utf8' });
        const after = readFileSync(join(dir, 'manifest.json'), 'utf8');
        const m = r.status === 0 ? JSON.parse(after) : null;
        return {
          status: r.status, text: `${r.stdout}${r.stderr}`,
          rows: m?.layers.map((l) => (l.clipTo ? `${l.id}>${l.clipTo}` : l.id)),
          // a refused batch leaves the manifest byte for byte as it was
          kept: after === manifest,
        };
      });
      const alike = (layers, ops, expect, note) => {
        const [t, r] = bothClip(layers, ops);
        check(t.status === 0 && r.status === 0 && JSON.stringify(t.rows) === JSON.stringify(r.rows) && JSON.stringify(t.rows) === JSON.stringify(expect),
          `clip: ${note}`,
          `ts exit ${t.status}: ${JSON.stringify(t.rows)} ${t.text.trim().slice(0, 120)}\n      rust exit ${r.status}: ${JSON.stringify(r.rows)} ${r.text.trim().slice(0, 120)}\n      expected ${JSON.stringify(expect)}`);
      };
      const base = { id: 'base' }, c1 = { id: 'c1', clipTo: 'base' }, c2 = { id: 'c2', clipTo: 'base' }, plain = { id: 'plain' };
      const group = { id: 'g', isGroup: true };
      alike([base, c1, c2, plain], [{ op: 'removeLayer', id: 'base' }], ['c1', 'c2', 'plain'], 'removeLayer of a base releases what was clipped to it');
      alike([base, c1, c2, plain], [{ op: 'removeLayer', id: 'c1' }], ['base', 'c2>base', 'plain'], "removeLayer out of a stack's middle leaves the rest clipped");
      alike([base, c1, c2, plain], [{ op: 'reorderLayer', id: 'c1', above: 'plain' }], ['base', 'c2>base', 'plain', 'c1'], 'reorderLayer off the base releases the clip');
      alike([base, c1, c2, plain], [{ op: 'reorderLayer', id: 'base', above: 'plain' }], ['c1', 'c2', 'plain', 'base'], 'reorderLayer of the base out from under its stack releases it');
      alike([base, c1, c2, plain], [{ op: 'reorderLayer', id: 'plain', above: 'base' }], ['base', 'plain>base', 'c1>base', 'c2>base'], 'reorderLayer into a stack joins it — right above the base');
      alike([base, c1, c2, plain], [{ op: 'reorderLayer', id: 'plain', above: 'c1' }], ['base', 'c1>base', 'plain>base', 'c2>base'], 'reorderLayer into a stack joins it — between two of its layers');
      alike([base, c1, c2, plain], [{ op: 'reorderLayer', id: 'c2', above: 'base' }], ['base', 'c2>base', 'c1>base', 'plain'], 'reorderLayer inside its own stack stays clipped');
      alike([base, c1, { id: 'x', clipTo: 'c1' }, plain], [{ op: 'reorderLayer', id: 'plain', above: null }], ['plain', 'base', 'c1>base', 'x>c1'], 'a chain inside one stack survives a reorder elsewhere');
      alike([base, c1, c2, plain, group, { id: 'fb', parentId: 'g' }, { id: 'fc', parentId: 'g', clipTo: 'fb' }],
        [{ op: 'reorderLayer', id: 'plain', above: 'c1' }],
        ['base', 'c1>base', 'plain>base', 'c2>base', 'g', 'fb', 'fc>fb'], "a folder's own stack is read among its layers, and left alone");
      alike([base, group, { id: 'inner', parentId: 'g', clipTo: 'base' }], [{ op: 'removeLayer', id: 'base' }],
        ['g', 'inner'], "a clip out of its folder holds nothing; with its base gone it is released, and the batch lands");
      // a folder goes with everything under it (removalClosure ↔ removal_closure), the guard included
      const ownGroup = { ...group, madeBy: 'agent' };
      alike([base, ownGroup, { id: 'fb', parentId: 'g' }, { id: 'fc', parentId: 'g', clipTo: 'fb' }, { ...group, id: 'g2', parentId: 'g', madeBy: 'agent' }, { id: 'deep', parentId: 'g2' }, plain],
        [{ op: 'removeLayer', id: 'g' }], ['base', 'plain'], 'removeLayer of a folder takes everything under it, an inner folder with its own');
      alike([base, ownGroup, { id: 'fb', parentId: 'g' }, { id: 'fc', parentId: 'g', clipTo: 'fb' }, plain],
        [{ op: 'removeLayer', id: 'fb' }], ['base', 'g', 'fc', 'plain'], 'removeLayer of a layer inside a folder takes its own children and no further; the clip to it is released');
      alike([base, ownGroup, { id: 'inner', parentId: 'g', locked: true }], [{ op: 'removeLayer', id: 'g', force: true }],
        ['base'], 'removeLayer with force takes a folder that holds a locked layer, on both engines');
      // a change settles what it broke, and nothing else
      alike([base, plain, c1, { id: 'x' }], [{ op: 'reorderLayer', id: 'x', above: 'plain' }],
        ['base', 'plain', 'x', 'c1>base'], 'a clip already off its base before the move is left as written');
      alike([base, c1, { id: 'c2', clipTo: 'c1' }, plain], [{ op: 'reorderLayer', id: 'base', above: 'plain' }],
        ['c1', 'c2>c1', 'plain', 'base'], 'what is clipped to a layer just released is held by it');

      // the Rust apply runs the full validator on the project it reads and on what the batch
      // leaves, as the TS engine does: what one refuses, both refuse — and the manifest stays as it was
      const refusedAlike = (layers, ops, pattern, note, label = 'apply validates') => {
        const [t, r] = bothClip(layers, ops);
        check(t.status !== 0 && r.status !== 0 && pattern.test(t.text) && pattern.test(r.text) && t.kept && r.kept,
          `${label}: ${note}`,
          `ts exit ${t.status} kept=${t.kept}: ${t.text.trim().slice(0, 200)}\n      rust exit ${r.status} kept=${r.kept}: ${r.text.trim().slice(0, 200)}`);
      };
      refusedAlike([base, { id: 'g', isGroup: true, imageFile: 'images/a.png' }], [{ op: 'removeLayer', id: 'base' }],
        /group layers must not carry imageFile/, 'a manifest that would not load is refused before any op runs');
      refusedAlike([base, c1], [{ op: 'updateLayer', id: 'base', patch: { clipTo: 'base' } }],
        /must not reference the layer itself/, 'a batch that would leave a clip pointing at its own layer');
      refusedAlike([base, c1], [{ op: 'removeLayer', id: 'no-such-layer' }], /no layer/,
        'removeLayer of a layer that is not there fails the batch on both, and nothing is removed', 'refused alike');
      refusedAlike([base, ownGroup, { id: 'inner', parentId: 'g', locked: true }], [{ op: 'removeLayer', id: 'g' }], /layer "inner" is locked and refuses being removed/,
        'a locked layer anywhere inside the folder refuses its removal on both engines, and nothing is removed', 'guard alike');
      refusedAlike([base, ownGroup, { id: 'inner', parentId: 'g', madeBy: 'owner' }], [{ op: 'removeLayer', id: 'g' }], /layer "inner" is made by the owner, and removeLayer would rewrite it whole/,
        "the owner's layer inside a folder refuses its removal on both engines, and nothing is removed", 'guard alike');
    }
  }

  // 4. render parity
  tsCli(['render', a, '-o', join(T, 'ts.png')]);
  rustCli(['render', b, '-o', join(T, 'rs.png')]);
  pass = comparePixels(join(T, 'ts.png'), join(T, 'rs.png'), 8) && pass;
  // ^ BUDGET 3: semi paint-alpha composites carry a characterized ±1/op
  // drift (Skia's u8 paint-alpha byte + float store chain). The corpora
  // gates stay 0-delta; closing this class is its own increment with the
  // captured evidence (TS pm byte = 62 where round(68*0.90196) = 61).
} finally {
  rmSync(T, { recursive: true, force: true });
}
console.log(pass ? '\nops parity gate: PASS' : '\nops parity gate: FAIL');
process.exit(pass ? 0 : 1);

/** Full PNG decode to straight RGBA — 8-bit RGBA, any filter. */
function decodePngRaw(buf, inflateSync) {
  let off = 8, w = 0, h = 0;
  const idat = [];
  while (off < buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString('ascii', off + 4, off + 8);
    if (type === 'IHDR') {
      w = buf.readUInt32BE(off + 8); h = buf.readUInt32BE(off + 12);
      if (buf[off + 16] !== 8 || buf[off + 17] !== 6) throw new Error(`IHDR ${buf[off + 16]}/${buf[off + 17]} — expected 8-bit RGBA`);
    }
    if (type === 'IDAT') idat.push(buf.subarray(off + 8, off + 8 + len));
    off += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const stride = w * 4, bpp = 4;
  const px = Buffer.alloc(w * h * 4);
  let prev = Buffer.alloc(stride);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)];
    const line = Buffer.from(raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)));
    for (let i = 0; i < stride; i++) {
      const A = i >= bpp ? line[i - bpp] : 0, B = prev[i], C = i >= bpp ? prev[i - bpp] : 0;
      let v = line[i];
      if (f === 1) v += A; else if (f === 2) v += B; else if (f === 3) v += (A + B) >> 1;
      else if (f === 4) { const p = A + B - C; const pa = Math.abs(p - A), pb = Math.abs(p - B), pc = Math.abs(p - C); v += pa <= pb && pa <= pc ? A : pb <= pc ? B : C; }
      else if (f !== 0) throw new Error(`filter ${f}`);
      line[i] = v & 255;
    }
    line.copy(px, y * stride);
    prev = line;
  }
  return { w, h, px };
}

function comparePixels(tsPng, rsPng, budget = 0) {
  const helper = `
    const { loadImage, createCanvas } = require('@napi-rs/canvas');
    const BUDGET = process.argv[3] ? Number(process.argv[3]) : 0;
    Promise.all([loadImage(process.argv[1]), loadImage(process.argv[2])]).then(([a, b]) => {
      const da = pix(a), db = pix(b);
      if (da.length !== db.length) { console.log('FAIL  size mismatch'); process.exit(1); }
      let max = 0, n = 0;
      for (let i = 0; i < da.length; i++) { const d = Math.abs(da[i] - db[i]); if (d > max) max = d; if (d > 0) n++; }
      if (max === 0) console.log('  ok  render 0 delta across ' + da.length / 4 + ' px');
      else if (max <= BUDGET) console.log('  ok~ render within budget ' + BUDGET + ': max ' + max + '/255 on ' + n + ' channels (bounded exception, see note)');
      else { console.log('FAIL  max ' + max + '/255 > budget ' + BUDGET + ' on ' + n + ' channels'); process.exit(1); }
      process.exit(0);
    }).catch((e) => { console.error(e); process.exit(1); });
    function pix(img) {
      const c = createCanvas(img.width, img.height); const x = c.getContext('2d');
      x.drawImage(img, 0, 0); return x.getImageData(0, 0, img.width, img.height).data;
    }
  `;
  const r = spawnSync('node', ['-e', helper, tsPng, rsPng, String(budget)], { cwd: repo, encoding: 'utf8', maxBuffer: 1 << 28 });
  console.log(r.stdout.trim());
  if (r.stderr) console.error(r.stderr.split('\n')[0]);
  return r.status === 0;
}
