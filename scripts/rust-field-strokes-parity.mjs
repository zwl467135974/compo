#!/usr/bin/env node
/**
 * rust-field-strokes-parity — `fieldStrokes` through the TS engine and the
 * Rust engine must plan the same strokes and write the same layer: the Rust
 * planner (engine-rs/src/field_strokes.rs) mirrors src/paint/field-strokes.ts
 * and the tone-bands kernel it measures its palette with, and this is the
 * gate that keeps the two at one plan. Records and the native bake, the
 * palette's four ways, a region from a mask and from the source's own
 * transparency, the parameters across their ranges, pictures with no
 * direction to follow, and the refusals — the same words from both engines.
 * What the mirror does not carry it refuses by name (last block).
 *
 * Run: node scripts/rust-field-strokes-parity.mjs
 */
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCanvas } from '@napi-rs/canvas';

const repo = resolve(fileURLToPath(new URL('..', import.meta.url)));
const RUST = join(repo, 'engine-rs', 'target', 'release', process.platform === 'win32' ? 'compo-rs.exe' : 'compo-rs');
if (!existsSync(RUST)) {
  const b = spawnSync('cargo', ['build', '--release', '--manifest-path', join(repo, 'engine-rs', 'Cargo.toml')], { stdio: 'inherit', shell: true });
  if (b.status !== 0) process.exit(1);
}
const TSX = join(repo, 'node_modules', 'tsx', 'dist', 'cli.mjs');

const W = 200, H = 150;
/** a picture from a function of its pixels (straight RGBA, written through a canvas) */
function png(w, h, at) {
  const cv = createCanvas(w, h);
  const x = cv.getContext('2d');
  const d = x.createImageData(w, h);
  for (let y = 0; y < h; y++) for (let i = 0; i < w; i++) {
    const [r, g, b, a] = at(i, y);
    const o = (y * w + i) * 4;
    d.data[o] = r; d.data[o + 1] = g; d.data[o + 2] = b; d.data[o + 3] = a ?? 255;
  }
  x.putImageData(d, 0, 0);
  return cv.toBuffer('image/png');
}
/** a small deterministic hash: picture noise both engines read from one file */
const hash = (x, y, s) => {
  let h = (x * 374761393 + y * 668265263 + s * 982451653) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};
const PICTURES = {
  waves: png(W, H, (x, y) => { const v = 128 + 60 * Math.sin(x * 0.11 + 2 * Math.sin(y * 0.07)) * Math.cos(y * 0.09); return [v, 255 - v, v * 0.5 + 60]; }),
  rings: png(W, H, (x, y) => { const v = 128 + 100 * Math.sin(Math.hypot(x - 100, y - 75) * 0.25); return [v + 20, v, v - 20]; }),
  // a tensor whose doubled-angle vector cancels: no direction, everywhere
  checker: png(W, H, (x, y) => { const v = ((x >> 1) + (y >> 1)) & 1 ? 255 : 0; return [v, v, v]; }),
  flat: png(W, H, () => [137, 134, 130]),
  // a cut-out with a soft edge on transparency: its region comes from its own alpha
  cut: png(W, H, (x, y) => { const d = Math.hypot(x - 110, y - 70) / 60; const a = Math.max(0, Math.min(1, (1 - d) * 3)); const v = 128 + 70 * Math.sin(x * 0.2) * Math.cos(y * 0.13); return [v + 30, v, v - 30, Math.round(a * 255)]; }),
  noise: png(W, H, (x, y) => { const v = 128 + 50 * Math.sin(x * 0.031 + y * 0.017) + 40 * Math.cos(x * 0.013 - y * 0.041) + (hash(x, y, 1) - 0.5) * 24; return [v, v * 0.9 + 10, 255 - v]; }),
  loose: png(W, H, () => [200, 10, 10]),
};
// a mask the way the editor writes one: white inside, a soft fall to black outside
const framed = png(W, H, (x, y) => { const v = 128 + 60 * Math.sin((x + y) * 0.05) * Math.cos((x - y) * 0.04); return [v, 255 - v, 120]; });
PICTURES.framed = framed;

const TMP = mkdtempSync(join(tmpdir(), 'compo-field-parity-'));
const BASE = join(TMP, 'base');
mkdirSync(join(BASE, 'images'), { recursive: true });
for (const [name, buf] of Object.entries(PICTURES)) writeFileSync(join(BASE, 'images', `${name}.png`), buf);
writeFileSync(join(BASE, 'images', 'framed.mask.png'), png(W, H, (x, y) => { const d = Math.max(Math.abs(x - 100) - 60, Math.abs(y - 75) - 40); const v = Math.max(0, Math.min(255, Math.round((10 - d) * 25.5))); return [v, v, v]; }));
writeFileSync(join(BASE, 'manifest.json'), JSON.stringify({
  format: 'compo-project', version: 25, canvas: { width: W, height: H },
  layers: [
    { id: 'waves', kind: 'image', name: '波浪', imageFile: 'images/waves.png', madeBy: 'agent' },
    { id: 'rings', kind: 'image', name: 'rings', imageFile: 'images/rings.png', madeBy: 'agent' },
    { id: 'checker', kind: 'image', name: 'checker', imageFile: 'images/checker.png', madeBy: 'agent' },
    { id: 'flat', kind: 'image', name: 'flat', imageFile: 'images/flat.png', madeBy: 'agent' },
    { id: 'cut', kind: 'image', name: 'cut', imageFile: 'images/cut.png', madeBy: 'agent' },
    { id: 'noise', kind: 'image', name: 'noise', imageFile: 'images/noise.png', madeBy: 'agent' },
    { id: 'framed', kind: 'image', name: 'framed', imageFile: 'images/framed.png', madeBy: 'agent', mask: { file: 'images/framed.mask.png', enabled: true, linked: true } },
    { id: 'alias', kind: 'image', name: 'alias', imageFile: 'images/waves.png', madeBy: 'agent', visible: true, opacity: 1, blendMode: 'normal' },
    { id: 'kept', kind: 'image', name: 'kept', imageFile: 'images/loose.png', madeBy: 'agent' },
    { id: 'faded', kind: 'image', name: 'faded', imageFile: 'images/waves.png', madeBy: 'agent', opacity: 0.5 },
    { id: 'hidden', kind: 'image', name: 'hidden', imageFile: 'images/waves.png', madeBy: 'agent', visible: false },
    { id: 'plate', kind: 'solid', name: 'plate', madeBy: 'agent', solid: { color: [255, 0, 0] } },
  ],
}));

const tsApply = (dir, opsPath) => spawnSync(process.execPath, [TSX, 'src/cli.ts', 'apply', dir, opsPath], { cwd: repo, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
const rsApply = (dir, opsPath) => spawnSync(RUST, ['apply', dir, opsPath], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });

let failed = 0;
let passed = 0, textsAlike = 0;
const kinds = { same: 0, refused: 0, mirror: 0 };

/** the engine's reason, as one line: from the first message prefix on */
const reason = (text) => {
  const m = `${text}`.match(/(?:fieldStrokes|op failed|render view): [^\n]*/);
  return m ? m[0].trim() : `${text}`.trim().split('\n').pop().trim();
};
/** a manifest with the recipes' clocks out (each engine has its own) */
const unclocked = (v) => {
  if (Array.isArray(v)) return v.map(unclocked);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).filter(([k]) => k !== 'at').map(([k, x]) => [k, unclocked(x)]));
  return v;
};
const filesUnder = (dir) => readdirSync(dir, { recursive: true }).map(String).sort();

/** one op through both engines on fresh copies: the same layer file, the same manifest */
function same(op, note, base = BASE) {
  const id = op.id ?? op[0].id;
  const a = join(TMP, `ts-${passed + failed}`);
  const b = join(TMP, `rs-${passed + failed}`);
  cpSync(base, a, { recursive: true });
  cpSync(base, b, { recursive: true });
  writeFileSync(join(a, 'ops.json'), JSON.stringify([op], null, 1));
  writeFileSync(join(b, 'ops.json'), JSON.stringify([op], null, 1));
  const ts = tsApply(a, join(a, 'ops.json'));
  const rs = rsApply(b, join(b, 'ops.json'));
  const say = (ok, why) => { if (ok) { passed++; kinds.same++; console.log(`  ok  ${note}`); } else { failed++; console.log(`FAIL  ${note}\n      ${why}`); } };
  if (ts.status !== 0 || rs.status !== 0) {
    say(false, `an engine refused — ts: ${reason(ts.stderr || ts.stdout)} | rust: ${reason(rs.stderr || rs.stdout)}`);
    return;
  }
  const file = `images/${id}.png`;
  const fa = readFileSync(join(a, file));
  const fb = readFileSync(join(b, file));
  let bytes = 0;
  const n = Math.min(fa.length, fb.length);
  for (let i = 0; i < n; i++) if (fa[i] !== fb[i]) bytes++;
  const ma = readFileSync(join(a, 'manifest.json'), 'utf8');
  const mb = readFileSync(join(b, 'manifest.json'), 'utf8');
  const sameValues = JSON.stringify(unclocked(JSON.parse(ma))) === JSON.stringify(unclocked(JSON.parse(mb)));
  if (sameValues && ma.replace(/"at": \d+/g, '"at": 0') === mb.replace(/"at": \d+/g, '"at": 0')) textsAlike++;
  const files = JSON.stringify(filesUnder(join(a, 'images'))) === JSON.stringify(filesUnder(join(b, 'images')));
  const firstDiff = () => {
    const la = unclocked(JSON.parse(ma)).layers, lb = unclocked(JSON.parse(mb)).layers;
    for (let i = 0; i < Math.max(la.length, lb.length); i++) {
      const x = JSON.stringify(la[i]), y = JSON.stringify(lb[i]);
      if (x !== y) {
        let k = 0; while (x[k] === y[k] && k < x.length) k++;
        return `layer ${i}: …${x.slice(Math.max(0, k - 60), k + 90)} vs …${y.slice(Math.max(0, k - 60), k + 90)}`;
      }
    }
    return 'layer lists agree';
  };
  say(fa.length === fb.length && bytes === 0 && sameValues && files,
    `${bytes} of ${n} file bytes differ (sizes ${fa.length} / ${fb.length}); manifest ${sameValues ? 'values agree' : `differ: ${firstDiff()}`}${files ? '' : '; the image folders differ'}`);
}

/** an op both engines refuse, in the same words */
function refused(op, note, base = BASE) {
  const a = join(TMP, `ts-x${passed + failed}`);
  const b = join(TMP, `rs-x${passed + failed}`);
  cpSync(base, a, { recursive: true });
  cpSync(base, b, { recursive: true });
  writeFileSync(join(a, 'ops.json'), JSON.stringify([op]));
  writeFileSync(join(b, 'ops.json'), JSON.stringify([op]));
  const ts = tsApply(a, join(a, 'ops.json'));
  const rs = rsApply(b, join(b, 'ops.json'));
  const t = reason(ts.stdout + ts.stderr), r = reason(rs.stdout + rs.stderr);
  if (ts.status !== 0 && rs.status !== 0 && t === r) { passed++; kinds.refused++; console.log(`  ok  refused alike — ${note}`); } else {
    failed++; console.log(`FAIL  ${note}\n      ts exit ${ts.status}: ${t}\n      rust exit ${rs.status}: ${r}`);
  }
}

/** an op the TS engine carries and the mirror refuses by name */
function mirrorRefuses(op, pattern, note, base = BASE) {
  const a = join(TMP, `ts-m${passed + failed}`);
  const b = join(TMP, `rs-m${passed + failed}`);
  cpSync(base, a, { recursive: true });
  cpSync(base, b, { recursive: true });
  writeFileSync(join(a, 'ops.json'), JSON.stringify([op]));
  writeFileSync(join(b, 'ops.json'), JSON.stringify([op]));
  const ts = tsApply(a, join(a, 'ops.json'));
  const rs = rsApply(b, join(b, 'ops.json'));
  const r = reason(rs.stdout + rs.stderr);
  if (ts.status === 0 && rs.status !== 0 && pattern.test(r)) { passed++; kinds.mirror++; console.log(`  ok  the mirror refuses, the TS engine does not — ${note}`); } else {
    failed++; console.log(`FAIL  ${note}\n      ts exit ${ts.status}: ${reason(ts.stdout + ts.stderr)}\n      rust exit ${rs.status}: ${r}`);
  }
}

// a fixture with a tone layer's curve to read (made by the TS engine), and a
// canvas too small for a direction field
const TONES = join(TMP, 'tones');
cpSync(BASE, TONES, { recursive: true });
writeFileSync(join(TONES, 'ops.json'), JSON.stringify([
  { op: 'toneBands', id: 'tones', source: 'waves' },
  { op: 'fieldStrokes', id: 'ink', source: 'waves', bake: 'native', seed: 3 },
]));
{
  const ts = tsApply(TONES, join(TONES, 'ops.json'));
  if (ts.status !== 0) { console.log(`the fixture's tone layer failed: ${ts.stderr}`); process.exit(1); }
}
const TINY = join(TMP, 'tiny');
mkdirSync(join(TINY, 'images'), { recursive: true });
writeFileSync(join(TINY, 'images', 'dot.png'), png(2, 2, (x, y) => [x * 200, y * 200, 90]));
writeFileSync(join(TINY, 'manifest.json'), JSON.stringify({ format: 'compo-project', version: 25, canvas: { width: 2, height: 2 }, layers: [{ id: 'dot', kind: 'image', imageFile: 'images/dot.png', madeBy: 'agent' }] }));

const FS = (o) => ({ op: 'fieldStrokes', source: 'waves', id: 'strokes', ...o });

console.log('fieldStrokes: TS against Rust — records and the native bake');
same(FS({}), 'records, the defaults');
same(FS({ bake: 'native' }), 'the native bake, the defaults');
same(FS({ bake: 'native', seed: 12345 }), 'the native bake, another seed');
same(FS({ above: 'checker', name: '自定义' }), 'placed by `above`, with a name');
same(FS({ above: 'plate', bake: 'native' }), 'above a solid layer');
same({ ...FS({}), source: 'alias' }, 'a source carrying the defaults an editor writes (visible, opacity 1, normal)');
same({ ...FS({}), source: 'hidden' }, 'a hidden source: a named layer is shown whatever its eye icon');

console.log('  the parameters');
for (const [note, p] of [
  ['radius 40', { radius: 40 }], ['radius 2.6', { radius: 2.6 }],
  ['spacing 12', { spacing: 12 }], ['spacing 0.9 (dense, baked)', { spacing: 0.9, bake: 'native' }], ['spacing 60', { spacing: 60 }],
  ['length [40, 80]', { length: [40, 80] }], ['length 4000, baked', { length: 4000, bake: 'native' }], ['length 12 (one number)', { length: 12 }],
  ['width [1, 6]', { width: [1, 6] }], ['width 0.5', { width: 0.5 }], ['width 60', { width: 60 }],
  ['opacity [1, 1]', { opacity: [1, 1] }], ['opacity 0.01', { opacity: 0.01 }],
  ['hardness 0', { hardness: 0 }], ['hardness 1', { hardness: 1 }], ['step 0.5', { step: 0.5 }], ['step 50', { step: 50 }],
  ['minCoherence 0', { minCoherence: 0 }], ['minCoherence 0.3', { minCoherence: 0.3 }], ['minCoherence 0.6', { minCoherence: 0.6 }],
  ['toneBelow 100', { toneBelow: 100 }], ['erode 12', { erode: 12 }], ['erode 70', { erode: 70 }],
  ['taper 0', { taper: 0 }], ['taper 1', { taper: 1 }], ['jitter 128', { jitter: 128 }], ['shift 1', { shift: 1 }], ['shift 0', { shift: 0 }],
  ['seed 0', { seed: 0 }], ['seed 2147483647', { seed: 2147483647 }], ['seed 7.9 (truncated)', { seed: 7.9 }],
  ['a range given high to low', { length: [80, 40], width: [4, 1] }],
  ['everything at once', { radius: 3, spacing: 2.5, length: [6, 60], width: [0.5, 5], opacity: [0.02, 1], hardness: 0.3, step: 1.25, minCoherence: 0.05, erode: 3, taper: 0.85, jitter: 90, shift: 0.7, seed: 4242, toneBelow: 30 }],
]) same(FS({ ...p, bake: note.includes('baked') ? 'native' : undefined }), note);

console.log('  the pictures');
for (const name of ['rings', 'checker', 'noise', 'cut']) {
  same({ ...FS({}), source: name }, `source ${name}, records`);
  same({ ...FS({ bake: 'native', spacing: 1 }), source: name }, `source ${name}, dense native bake`);
}

console.log('  the region');
same(FS({ mask: { layer: 'framed' }, bake: 'native' }), 'a region from a layer\'s mask, baked');
same(FS({ mask: { layer: 'framed' }, spacing: 1.5 }), 'a region from a layer\'s mask, records');
same(FS({ mask: { layer: 'framed', channel: 'mask' } }), 'the mask channel named');
same(FS({ mask: { layer: 'cut', channel: 'alpha' }, bake: 'native' }), 'a region from a layer\'s own alpha');

console.log('  the palette');
same(FS({ palette: { colors: [[20, 10, 5], [200, 190, 180]] } }), 'given colours');
same(FS({ palette: { colors: [[0, 0, 0]] } }), 'one given colour');
same(FS({ palette: { colors: [[240, 10, 10], [10, 240, 10], [10, 10, 240], [128, 128, 128], [30, 30, 30]], bake: 'native', shift: 1 } }), 'given colours with every shift taken');
same(FS({ palette: { colors: [[30, 30, 30], [10, 240, 10], [128, 128, 128], [10, 10, 240]], blur: 4 } }), 'given colours high to low, a blurred tone field');
same(FS({ palette: { levels: [40, 120, 200] } }), 'given levels');
same(FS({ palette: { levels: [33.5], bake: 'native' } }), 'one given level');
for (const bands of [1, 2, 3, 4, 5, 8, 12]) same(FS({ palette: { bands } }), `bands ${bands}`);
same(FS({ palette: { bands: 4.7 } }), 'bands 4.7 (four)');
same(FS({ palette: { from: 'rings', bands: 4 } }), 'measured off another picture');
same(FS({ palette: { from: 'rings', blur: 6 } }), 'measured off another picture, blurred');
same(FS({ palette: { from: 'cut', bands: 5 } }), 'measured off a cut-out');
same({ ...FS({ palette: { from: 'cut', bands: 5 } }), source: 'cut' }, 'measured off a cut-out, over its own region');
same(FS({ palette: { blur: 0 } }), 'the source, unblurred');
same(FS({ palette: { curve: 'tones' } }), 'a tone layer\'s recorded curve', TONES);

console.log('  what both refuse, in the same words');
refused(FS({ source: 'nope' }), 'a source that is not there');
refused(FS({ source: 'plate' }), 'a solid layer as the source');
refused(FS({ radius: 0 }), 'radius 0: no neighbourhood to agree on a direction');
refused(FS({ id: 'waves' }), 'an id a layer has');
refused(FS({ id: 'loose' }), 'a file a layer has');
refused(FS({ radius: 999 }), 'radius out of range');
refused(FS({ spacing: 0.4 }), 'spacing out of range');
refused(FS({ length: [1, 2, 3] }), 'a range of three');
refused(FS({ length: [0, 30] }), 'a range out of range');
refused(FS({ width: 300 }), 'width out of range');
refused(FS({ opacity: 0 }), 'opacity out of range');
refused(FS({ hardness: null }), 'a null hardness');
refused(FS({ hardness: '0.5' }), 'a hardness that is not a number');
refused(FS({ step: 51 }), 'step out of range');
refused(FS({ erode: -1 }), 'erode out of range');
refused(FS({ jitter: 129 }), 'jitter out of range');
refused(FS({ shift: 2 }), 'shift out of range');
refused(FS({ seed: -1 }), 'a negative seed');
refused(FS({ seed: 2147483648 }), 'a seed past 2³¹ − 1');
refused(FS({ toneBelow: 256 }), 'toneBelow out of range');
refused(FS({ palette: { colors: [[10, 10, 10]], bands: 3 } }), 'colours and bands');
refused(FS({ palette: { colors: [[10, 10, 10]], levels: [4, 5] } }), 'colours and levels');
refused(FS({ palette: { colors: [[10, 10, 10]], from: 'rings' } }), 'colours and a picture');
refused(FS({ palette: { curve: 'tones', bands: 3 } }), 'a curve and bands', TONES);
refused(FS({ palette: { curve: 'tones', colors: [[1, 2, 3]] } }), 'a curve and colours', TONES);
refused(FS({ palette: { curve: 'tones', from: 'rings' } }), 'a curve and a picture', TONES);
refused(FS({ palette: { colors: [] } }), 'no colour');
refused(FS({ palette: { colors: [[1, 2]] } }), 'a colour of two');
refused(FS({ palette: { colors: [[1, 2, 300]] } }), 'a colour past 255');
refused(FS({ palette: { colors: [[10, 10, 10], [10, 10, 10]] } }), 'two colours at one luminance');
refused(FS({ palette: { levels: [] } }), 'no level');
refused(FS({ palette: { levels: [1, 'a'] } }), 'a level that is not a number');
refused(FS({ palette: { bands: 0 } }), 'no band');
refused(FS({ palette: { bands: -3 } }), 'a negative band count');
refused(FS({ palette: { curve: 'nope' } }), 'a curve naming no layer', TONES);
refused(FS({ palette: { curve: 'waves' } }), 'a curve on a layer without a recipe', TONES);
refused(FS({ palette: { curve: 'ink' } }), 'a curve on a layer with another op\'s recipe', TONES);
refused(FS({ mask: { layer: 'nope' } }), 'a mask layer that is not there');
refused(FS({ mask: { layer: 'waves' } }), 'a mask layer without a mask');
refused(FS({ above: 'nope' }), 'an `above` that is not there');
refused({ ...FS({}), source: 'flat' }, 'a flat source: no direction anywhere');
refused(FS({ spacing: 1 }), 'past the 10,000 cap of strokes-as-data');
refused(FS({ spacing: 1, bake: 'native', id: 'waves' }), 'a baked id a layer has');
refused({ op: 'fieldStrokes', source: 'dot', id: 's' }, 'a 2×2 canvas: no room for a field', TINY);

console.log('  what only the mirror refuses');
mirrorRefuses(FS({ bake: true }), /bake true \/ 'ts'/, 'bake true');
mirrorRefuses(FS({ bake: 'ts' }), /bake true \/ 'ts'/, "bake 'ts'");
mirrorRefuses({ ...FS({}), source: 'framed' }, /carries "mask"/, 'a masked source');
mirrorRefuses({ ...FS({}), source: 'faded' }, /carries "opacity"/, 'a source at half opacity');
mirrorRefuses(FS({ palette: { from: 'framed' } }), /carries "mask"/, 'a palette measured off a masked layer');

console.log(`field-strokes parity: ${passed} passed, ${failed} failed (${kinds.same} written alike, ${kinds.refused} refused alike, ${kinds.mirror} refused by the mirror alone)${failed ? '' : `; ${textsAlike} of the written pairs' manifests are also the same text`}`);
rmSync(TMP, { recursive: true, force: true });
process.exit(failed ? 1 : 0);
