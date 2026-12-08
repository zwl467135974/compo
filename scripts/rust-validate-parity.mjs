#!/usr/bin/env node
/**
 * rust-validate-parity — the Rust validator against the TS one, which is the
 * authority (`validateProject` in src/loader.ts): over every project in the
 * repository and a few made for the purpose, a document the TS accepts the
 * Rust accepts too (no false issues), and where both must refuse, both do.
 * The Rust validator was ported at format v13 and capped the version there
 * until 2026-11-28; this is what keeps it current.
 *
 * Run: node scripts/rust-validate-parity.mjs
 */
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCanvas } from '@napi-rs/canvas';
import { deflateSync } from 'node:zlib';

const repo = resolve(fileURLToPath(new URL('..', import.meta.url)));
const RUST = join(repo, 'engine-rs', 'target', 'release', process.platform === 'win32' ? 'compo-rs.exe' : 'compo-rs');
if (!existsSync(RUST)) {
  const b = spawnSync('cargo', ['build', '--release', '--manifest-path', join(repo, 'engine-rs', 'Cargo.toml')], { stdio: 'inherit', shell: true });
  if (b.status !== 0) process.exit(1);
}
const TSX = join(repo, 'node_modules', 'tsx', 'dist', 'cli.mjs');
const ts = (dir) => spawnSync(process.execPath, [TSX, 'src/cli.ts', 'validate', dir], { cwd: repo, encoding: 'utf8' });
const rs = (dir) => spawnSync(RUST, ['validate', dir], { encoding: 'utf8' });
const last = (r) => `${r.stdout}${r.stderr}`.trim().split('\n').filter(Boolean).slice(-2).join(' | ').slice(0, 260);

let passed = 0, failed = 0, noted = 0;
const say = (ok, name, why = '') => { if (ok) { passed++; } else { failed++; console.log(`FAIL  ${name}\n      ${why}`); } };

// ---- the projects of the repository ------------------------------------------------
const projects = [];
const walk = (d, depth) => {
  if (depth > 5) return;
  let ents;
  try { ents = readdirSync(d, { withFileTypes: true }); } catch { return; }
  for (const e of ents) {
    if (!e.isDirectory() || /node_modules|target|\.git|scratch/.test(e.name)) continue;
    const p = join(d, e.name);
    if (existsSync(join(p, 'manifest.json'))) {
      try {
        const m = JSON.parse(readFileSync(join(p, 'manifest.json'), 'utf8'));
        if (m.format === 'compo-project') { projects.push([p, m.version]); continue; }
      } catch { /* not ours */ }
    }
    walk(p, depth + 1);
  }
};
for (const d of ['demo', 'cases', 'materials', 'test', 'docs']) walk(join(repo, d), 0);

console.log(`validate: the Rust validator against the TS one — ${projects.length} projects of the repository`);
const versions = new Map();
let silent = 0;
for (const [dir, version] of projects) {
  const t = ts(dir);
  const r = rs(dir);
  versions.set(version, (versions.get(version) ?? 0) + 1);
  if (t.status === 0) {
    if (r.status === 0) { passed++; silent++; } else { failed++; console.log(`FAIL  ${dir} (v${version}): the TS accepts, the Rust refuses\n      rust: ${last(r)}`); }
  } else {
    // the TS refuses it: the document is broken by the authority's own rule, so
    // this gate has nothing to compare — it is named, not counted
    noted++;
    console.log(`  --  ${dir} (v${version}): the TS refuses it (${last(t)})`);
  }
}
console.log(`  ok  ${silent} projects the TS accepts, the Rust accepts (versions ${[...versions].map(([v, n]) => `v${v}×${n}`).join(' ')}); ${noted} the TS refuses, named above`);

// ---- made for the purpose: what the newer versions add -----------------------------
const TMP = mkdtempSync(join(tmpdir(), 'compo-validate-parity-'));
const png = (w, h, colour) => { const cv = createCanvas(w, h); const x = cv.getContext('2d'); x.fillStyle = colour; x.fillRect(0, 0, w, h); return cv.toBuffer('image/png'); };
const make = (name, manifest, files = { 'images/a.png': png(16, 16, '#336699') }) => {
  const dir = join(TMP, name);
  mkdirSync(join(dir, 'images'), { recursive: true });
  for (const [rel, bytes] of Object.entries(files)) writeFileSync(join(dir, rel), bytes);
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ format: 'compo-project', canvas: { width: 16, height: 16 }, ...manifest }, null, 2));
  return dir;
};
/** both validators on one document: `accept` is what the TS says, and the Rust has to agree */
const agree = (dir, note) => {
  const t = ts(dir);
  const r = rs(dir);
  say(t.status === 0 && r.status === 0, `${note}: accepted by both`, `ts exit ${t.status}: ${last(t)}\n      rust exit ${r.status}: ${last(r)}`);
};
const refuse = (dir, note, pattern) => {
  const t = ts(dir);
  const r = rs(dir);
  const text = `${r.stdout}${r.stderr}`;
  say(t.status !== 0 && r.status !== 0 && (!pattern || pattern.test(text)), `${note}: refused by both`, `ts exit ${t.status}: ${last(t)}\n      rust exit ${r.status}: ${last(r)}`);
};

const image = { id: 'pic', kind: 'image', imageFile: 'images/a.png', madeBy: 'agent' };
const solid = { id: 'flat', kind: 'solid', name: '肤色', solid: { color: [210, 170, 150] }, madeBy: 'owner' };
agree(make('v26', { version: 26, layers: [image] }), 'a v26 document');
const lockedStroke = { brush: { size: 8, hardness: 1 }, points: [{ x: 4, y: 4 }], seed: 1, lockAlpha: true };
agree(make('v27-lock', { version: 27, layers: [{ ...image, strokes: [lockedStroke] }] }), 'a v27 document with a locked stroke record');
refuse(make('v26-lock', { version: 26, layers: [{ ...image, strokes: [lockedStroke] }] }), 'a locked stroke record at v26', /need version 27/);
refuse(make('lock-false', { version: 27, layers: [{ ...image, strokes: [{ ...lockedStroke, lockAlpha: false }] }] }), 'a stroke record whose lockAlpha is false', /lockAlpha must be true/);
// a record's selection by its shape (2026-12-01): both validators read it as the TS loader does
const plainStroke = { brush: { size: 8, hardness: 1 }, points: [{ x: 4, y: 4 }], seed: 1 };
const selection = { w: 4, h: 4, enc: 'delta1', data: 'A/8AAwAAAA==' }; // a 4×4 plane, every pixel selected
const zlibSelection = { w: 4, h: 4, enc: 'zlib', data: deflateSync(Buffer.alloc(16, 255)).toString('base64') };
agree(make('v27-sel', { version: 27, layers: [{ ...image, strokes: [{ ...plainStroke, selection }] }] }), 'a v27 document with a stroke record carrying a selection');
agree(make('v29-zlib-sel', { version: 29, layers: [{ ...image, strokes: [{ ...plainStroke, selection: zlibSelection }] }] }), 'a v29 document with a zlib selection');
refuse(make('v28-zlib-sel', { version: 28, layers: [{ ...image, strokes: [{ ...plainStroke, selection: zlibSelection }] }] }), 'a zlib selection at v28', /needs version 29/);
refuse(make('zlib-sel-garbage', { version: 29, layers: [{ ...image, strokes: [{ ...plainStroke, selection: { ...zlibSelection, data: '!!!!' } }] }] }), 'a zlib selection that is not base64', /zlib plane/);
refuse(make('sel-enc', { version: 27, layers: [{ ...image, strokes: [{ ...plainStroke, selection: { ...selection, enc: 'zip' } }] }] }), 'a stroke record whose selection is in an encoding this build cannot read', /not known here/);
refuse(make('sel-garbage', { version: 27, layers: [{ ...image, strokes: [{ ...plainStroke, selection: { ...selection, data: '!!!!' } }] }] }), 'a stroke record whose selection is not base64', /delta1 plane/);
refuse(make('sel-torn', { version: 27, layers: [{ ...image, strokes: [{ ...plainStroke, selection: { ...selection, data: 'A/8AAwAA' } }] }] }), 'a stroke record whose selection is a torn plane', /delta1 plane/);
refuse(make('sel-dims', { version: 27, layers: [{ ...image, strokes: [{ ...plainStroke, selection: { ...selection, w: 0 } }] }] }), 'a stroke record whose selection has no size', /positive integers/);
agree(make('v25-solid', { version: 25, layers: [image, solid] }), 'a solid layer (v25)');
agree(make('v26-input', { version: 26, layers: [{ ...image, recipe: { op: 'warp', by: 'agent', at: 1, params: { id: 'pic' }, input: { file: 'images/gone.png', stamp: '12:345.6', transform: { x: 1, y: 2 } } } }] }), 'a recipe with an input the project no longer holds (it is a record, not a file to check)');
agree(make('v26-tail', { version: 26, layers: [{ ...image, recipe: { op: 'cleanMatte', by: 'owner', at: 1, params: {}, input: { file: 'images/a.png', stamp: '12:345' } } }, { ...solid, recipe: { op: 'toneBands', part: 'tone 2', by: 'owner', at: 1, params: {}, seed: 7 } }] }), 'recipes by both hands, with and without an input');
// what a recipe's input has to look like (v26): both validators enforce the same rule
refuse(make('input-bad', { version: 26, layers: [{ ...image, recipe: { op: 'warp', params: {}, input: { file: 7 } } }] }), 'a recipe input without its file and stamp', /recipe\.input must be \{ file, stamp \}/);
// the solid layer's own rules
refuse(make('solid-bare', { version: 26, layers: [{ id: 'flat', kind: 'solid' }] }), 'a solid layer without its colour', /solid/);
refuse(make('solid-colour', { version: 26, layers: [{ id: 'flat', kind: 'solid', solid: { color: [1, 2, 300] } }] }), 'a solid layer with a colour past 255', /solid/);
// where both must agree on the ceiling, and on a mask stroke's record's place
agree(make('v28', { version: 28, layers: [image] }), 'a v28 document');
agree(make('v29', { version: 29, layers: [image] }), 'a v29 document');
agree(make('v30', { version: 30, layers: [image] }), 'a v30 document');
refuse(make('v31', { version: 31, layers: [image] }), 'a version past the current one', /version must be 1\.\.30/);
refuse(make('v0', { version: 0, layers: [image] }), 'no version at all worth the name', /version must be 1\.\.30/);
// a stroke record's grain (v30): both validators take it to 30, and check its shape in the same words
const grain = { style: 'canvas', size: 64, seed: 3, depth: 1 };
agree(make('v30-grain', { version: 30, layers: [{ ...image, strokes: [{ ...plainStroke, grain }] }] }), 'a v30 document with a stroke record carrying grain');
refuse(make('v29-grain', { version: 29, layers: [{ ...image, strokes: [{ ...plainStroke, grain }] }] }), 'a stroke record carrying grain at v29', /needs version 30/);
refuse(make('grain-style', { version: 30, layers: [{ ...image, strokes: [{ ...plainStroke, grain: { ...grain, style: 'silk' } }] }] }), 'a grain of a style the engine does not know', /grain\.style must be noise, canvas, paper or dots/);
refuse(make('grain-depth', { version: 30, layers: [{ ...image, strokes: [{ ...plainStroke, grain: { style: 'paper', depth: 2 } }] }] }), 'a grain whose depth is out of range', /grain\.depth must be a number in 0\.\.1/);
refuse(make('grain-size', { version: 30, layers: [{ ...image, strokes: [{ ...plainStroke, grain: { depth: 0.5, size: 12.5 } }] }] }), 'a grain whose size is not an integer', /grain\.size must be a non-negative integer/);
refuse(make('grain-seed', { version: 30, layers: [{ ...image, strokes: [{ ...plainStroke, grain: { depth: 0.5, seed: -1 } }] }] }), 'a grain whose seed is negative', /grain\.seed must be a non-negative integer/);
refuse(make('grain-shape', { version: 30, layers: [{ ...image, strokes: [{ ...plainStroke, grain: 'canvas' }] }] }), 'a grain that is not an object', /grain must be an object/);
agree(make('v29-grain-null', { version: 29, layers: [{ ...image, strokes: [{ ...plainStroke, grain: null }] }] }), 'a null grain is no grain: a v29 document stands');
agree(make('mask-in-strokes-v28', { version: 28, layers: [{ ...image, strokes: [{ ...plainStroke, target: 'mask' }] }] }), "a mask stroke's record inside a layer's strokes at v28");
refuse(make('mask-in-strokes-v27', { version: 27, layers: [{ ...image, strokes: [{ ...plainStroke, target: 'mask' }] }] }), "a mask stroke's record inside a layer's strokes at v27", /needs version 28/);
refuse(make('missing-file', { version: 26, layers: [{ ...image, imageFile: 'images/none.png' }] }), 'a layer whose file is not there', /none\.png/);
refuse(make('absolute', { version: 26, layers: [{ ...image, imageFile: '/etc/passwd' }] }), 'an absolute path', /absolute/);
refuse(make('escape', { version: 26, layers: [{ ...image, imageFile: 'images/../secret.png' }] }), 'a path out of the project', /inside the project|\.\./);
refuse(make('dup', { version: 26, layers: [image, { ...image }] }), 'two layers with one id', /duplicate|pic/);
refuse(make('blend', { version: 26, layers: [{ ...image, blendMode: 'sparkle' }] }), 'a blend mode that does not exist', /sparkle/);
// the two colour modes of the TS list: the Rust list had been left without them, unseen here because
// only a mode that does not exist was asked for — the Rust apply began to validate and hit them (2026-12-04)
agree(make('blend-colour', { version: 26, layers: [{ ...image, blendMode: 'darker-color' }, { ...image, id: 'pic2', blendMode: 'lighter-color' }] }), 'the darker-color and lighter-color blend modes');
refuse(make('kind', { version: 26, layers: [{ ...image, kind: 'hologram' }] }), 'a kind that does not exist', /kind/);
refuse(make('ext', { version: 26, layers: [{ ...image, imageFile: 'images/../README.md' }] }), 'nothing doing', /inside the project|\.\./);

// revisions and marks (item 3.14): both validators walk marks[] and revisions[] with the same rules
const revFiles = { 'images/a.png': png(16, 16, '#336699'), 'images/ov.png': png(16, 16, '#ffffff') };
const goodMark = { id: 'm-1', rect: [0, 0, 8, 8], text: 'edge looks soft', by: 'owner', at: 1000 };
const goodRev = {
  id: 'r-1', name: 'fix 1', layer: 'pic', by: 'owner', at: 1000, overlay: 'images/ov.png', marks: ['m-1'],
  strokes: [
    { ...plainStroke, by: 'owner' },
    { kind: 'density', tool: 'brush', points: [{ x: 2, y: 2, pressure: 1 }], size: 8, hardness: 1, opacity: 1, color: [0, 0, 0], target: 'pixels', space: 'layer', selection: false, lockAlpha: false, rendered: 'cpu', replay: 'exact', by: 'owner' },
    { kind: 'conv', tool: 'blur', points: [{ x: 2, y: 2 }], size: 8, strength: 0.5, replay: 'exact', by: 'owner' },
    { kind: 'stamp', tool: 'clone', replay: 'none', why: 'reads its source', by: 'owner' },
  ],
};
agree(make('rev-good', { version: 26, layers: [image], marks: [goodMark], revisions: [goodRev] }, revFiles), 'well-formed marks and revision with all four stroke kinds');
refuse(make('rev-bad-stroke', { version: 26, layers: [image], revisions: [{ ...goodRev, strokes: [{ kind: 'bogus', points: [{ x: 1, y: 1 }], by: 'owner' }] }] }, revFiles), 'a revision with a malformed stroke kind', /not one of density, conv, stamp/);
refuse(make('rev-bad-by', { version: 26, layers: [image], revisions: [{ ...goodRev, strokes: [{ ...plainStroke, by: 'agent' }] }] }, revFiles), 'a revision stroke not attributed to owner', /needs by: "owner"/);
refuse(make('rev-lock-v26', { version: 26, layers: [image], revisions: [{ ...goodRev, strokes: [{ ...lockedStroke, by: 'owner' }] }] }, revFiles), 'a carried context record in a revision at v26', /need version 27/);
agree(make('rev-lock-v27', { version: 27, layers: [image], revisions: [{ ...goodRev, strokes: [{ ...lockedStroke, by: 'owner' }] }] }, revFiles), 'a carried context record in a revision at v27');
refuse(make('rev-mask-v27', { version: 27, layers: [image], revisions: [{ ...goodRev, strokes: [{ ...plainStroke, target: 'mask', by: 'owner' }] }] }, revFiles), 'a mask stroke record in a revision at v27', /needs version 28/);
agree(make('rev-mask-v28', { version: 28, layers: [image], revisions: [{ ...goodRev, strokes: [{ ...plainStroke, target: 'mask', by: 'owner' }] }] }, revFiles), 'a mask stroke record in a revision at v28');
refuse(make('rev-missing-ov', { version: 26, layers: [image], revisions: [{ ...goodRev, overlay: 'images/missing.png' }] }, revFiles), 'a revision whose overlay file is missing', /missing\.png/);
refuse(make('mark-bad-rect', { version: 26, layers: [image], marks: [{ ...goodMark, rect: [0, 0, -4, 8] }] }, revFiles), 'a mark with a negative rect width', /rect must be/);
refuse(make('review-dup-id', { version: 26, layers: [image], marks: [{ ...goodMark, id: 'r-1' }], revisions: [goodRev] }, revFiles), 'duplicate id shared by a mark and a revision', /is duplicated/);

// fine-grained field parity (M2): adjustments (incl. wave + bokeh), spotChannels,
// recipe, madeBy/touchedBy, smartSource, faceFit, faceParse, conv
refuse(make('adj-gb-bad', { version: 26, layers: [{ id: 'a', kind: 'adjustment', adjustment: { type: 'gaussian-blur', radius: 0 } }] }), 'gaussian-blur with radius 0', /gaussian-blur\.radius/);
agree(make('adj-gb-ok', { version: 26, layers: [{ id: 'a', kind: 'adjustment', adjustment: { type: 'gaussian-blur', radius: 5 } }] }), 'gaussian-blur with valid radius');
refuse(make('adj-cr-bad', { version: 26, layers: [{ id: 'a', kind: 'adjustment', adjustment: { type: 'camera-raw', exposure: 9, mixer: { hue: [1, 2] } } }] }), 'camera-raw with out-of-range exposure and short mixer', /camera-raw\.exposure/);
refuse(make('adj-ts-bokeh', { version: 26, layers: [{ id: 'a', kind: 'adjustment', adjustment: { type: 'tilt-shift', blur: 8, bokeh: { brightness: 2 } } }] }), 'tilt-shift with out-of-range bokeh', /bokeh\.brightness/);
refuse(make('adj-wave-bad', { version: 26, layers: [{ id: 'a', kind: 'adjustment', adjustment: { type: 'wave', wavelength: [0, 10], amplitude: [1, 5] } }] }), 'wave with wavelength below 1', /wave\.wavelength/);
agree(make('adj-wave-ok', { version: 26, layers: [{ id: 'a', kind: 'adjustment', adjustment: { type: 'wave', wavelength: [8, 24], amplitude: [2, 10], shape: 'triangle', undefinedAreas: 'wrap' } }] }), 'well-formed wave adjustment');
refuse(make('adj-grain-bad', { version: 26, layers: [{ id: 'a', kind: 'adjustment', adjustment: { type: 'grain', amount: 50, size: 1.5 } }] }), 'grain with non-integer size', /grain\.size/);
refuse(make('adj-nlm-bad', { version: 26, layers: [{ id: 'a', kind: 'adjustment', adjustment: { type: 'denoise-nlm', strength: 150 } }] }), 'denoise-nlm with strength past 100', /denoise-nlm\.strength/);
refuse(make('spot-bad', { version: 26, layers: [image], spotChannels: [{ name: '', file: '../escape.png' }] }), 'spotChannels with empty name and escaped path', /spotChannels\[0\]/);
agree(make('spot-ok', { version: 26, layers: [image], spotChannels: [{ name: 'PANTONE 185', file: 'images/a.png', color: [220, 20, 40] }] }), 'well-formed spotChannels');
refuse(make('prov-bad', { version: 26, layers: [{ ...image, madeBy: 'bot', touchedBy: ['owner', 'x'] }] }), 'layer with invalid madeBy and touchedBy', /madeBy|touchedBy/);
refuse(make('smart-bad', { version: 26, layers: [{ ...image, smartSource: '../raw.psd' }] }), 'layer with escaped smartSource', /smartSource/);
refuse(make('facefit-v13', { version: 13, layers: [{ ...image, faceFit: { rows: {}, mult: [1], frgb: [], fcov: [] } }] }), 'faceFit at v13 refused', /faceFit requires version 14/);
agree(make('facefit-v14', { version: 14, layers: [{ ...image, faceFit: { rows: {}, mult: [1], frgb: [], fcov: [] } }] }), 'faceFit at v14 accepted');
refuse(make('faceparse-sum', { version: 20, layers: [{ ...image, faceParse: { W: 4, H: 4, rle: [12, 1] } }] }), 'faceParse rle not summing to W*H', /sum to W\*H/);
refuse(make('faceparse-cls', { version: 20, layers: [{ ...image, faceParse: { W: 4, H: 4, rle: [16, 25] } }] }), 'faceParse class label past 18', /class labels must be 0\.\.18/);
agree(make('faceparse-ok', { version: 20, layers: [{ ...image, faceParse: { W: 4, H: 4, rle: [16, 1] } }] }), 'well-formed faceParse at v20');
refuse(make('conv-v15', { version: 15, layers: [{ ...image, conv: [{ tool: 'blur', points: [{ x: 1, y: 1 }], size: 10, strength: 0.5 }] }] }), 'conv records at v15 refused', /conv records require version 16/);
refuse(make('conv-bad-tool', { version: 16, layers: [{ ...image, conv: [{ tool: 'paint', points: [{ x: 1, y: 1 }], size: 10, strength: 0.5 }] }] }), 'conv record with unknown tool', /conv\[0\]\.tool/);
agree(make('conv-ok', { version: 16, layers: [{ ...image, conv: [{ tool: 'smudge', points: [{ x: 1, y: 1, pressure: 0.8 }], size: 16, strength: 0.6 }] }] }), 'well-formed conv record at v16');

rmSync(TMP, { recursive: true, force: true });
console.log(`validate parity: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
