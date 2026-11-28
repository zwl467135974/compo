#!/usr/bin/env node
/**
 * rust-refine-mask-parity — `refineMask` through the TS engine and through
 * the Rust engine must write the same mask, pixel for pixel: the Rust side
 * is a port of the editor's own kernels (engine-rs/src/refine_mask.rs), and
 * this is the gate that keeps the two from drifting. Every pass alone, the
 * chain, the passes that read the image, the start from a layer's own
 * transparency, and the refusals.
 *
 * Run: node scripts/rust-refine-mask-parity.mjs
 */
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCanvas, loadImage } from '@napi-rs/canvas';

const repo = resolve(fileURLToPath(new URL('..', import.meta.url)));
const RUST = join(repo, 'engine-rs', 'target', 'release', process.platform === 'win32' ? 'compo-rs.exe' : 'compo-rs');
const TSX = join(repo, 'node_modules', 'tsx', 'dist', 'cli.mjs');

const W = 240, H = 180;
/** a picture with edges where the mask's boundary runs: a hard step down the middle, a dark slab, fine stripes */
function makePhoto() {
  const cv = createCanvas(W, H);
  const x = cv.getContext('2d');
  x.fillStyle = '#d8d2c8';
  x.fillRect(0, 0, W, H);
  x.fillStyle = '#2a2622';
  x.fillRect(W / 2, 0, W / 2, H);
  x.fillStyle = '#101010';
  x.fillRect(40, 60, 60, 90);
  x.fillStyle = '#f0ebe0';
  for (let y = 0; y < H; y += 6) x.fillRect(0, y, 40, 3);
  return cv.toBuffer('image/png');
}
/** the mask the passes start from: a soft-edged disc over the picture's step */
function makeMask() {
  const cv = createCanvas(W, H);
  const x = cv.getContext('2d');
  x.fillStyle = '#000';
  x.fillRect(0, 0, W, H);
  const g = x.createRadialGradient(118, 92, 30, 118, 92, 62);
  g.addColorStop(0, '#fff');
  g.addColorStop(1, '#000');
  x.fillStyle = g;
  x.beginPath();
  x.arc(118, 92, 62, 0, Math.PI * 2);
  x.fill();
  return cv.toBuffer('image/png');
}
/** a cut-out: an opaque blob with a soft edge on transparency, no mask yet */
function makeCut() {
  const cv = createCanvas(W, H);
  const x = cv.getContext('2d');
  const g = x.createRadialGradient(150, 70, 20, 150, 70, 50);
  g.addColorStop(0, 'rgba(200,120,90,1)');
  g.addColorStop(1, 'rgba(200,120,90,0)');
  x.fillStyle = g;
  x.fillRect(0, 0, W, H);
  return cv.toBuffer('image/png');
}

const TMP = mkdtempSync(join(tmpdir(), 'compo-refine-parity-'));
const BASE = join(TMP, 'base');
mkdirSync(join(BASE, 'images'), { recursive: true });
writeFileSync(join(BASE, 'images', 'photo.png'), makePhoto());
writeFileSync(join(BASE, 'images', 'photo.mask.png'), makeMask());
writeFileSync(join(BASE, 'images', 'cut.png'), makeCut());
writeFileSync(join(BASE, 'manifest.json'), JSON.stringify({
  format: 'compo-project', version: 13, canvas: { width: W, height: H },
  layers: [
    // the TS guard refuses a mask rewrite on a layer with no record of who made it
    { id: 'photo', kind: 'image', imageFile: 'images/photo.png', madeBy: 'agent', mask: { file: 'images/photo.mask.png', enabled: true, linked: true } },
    { id: 'cut', kind: 'image', imageFile: 'images/cut.png', madeBy: 'agent' },
    { id: 'grp', kind: 'image', isGroup: true, madeBy: 'agent' },
  ],
}));

const tsApply = (dir, opsPath) => spawnSync(process.execPath, [TSX, 'src/cli.ts', 'apply', dir, opsPath], { cwd: repo, encoding: 'utf8' });
const rsApply = (dir, opsPath) => spawnSync(RUST, ['apply', dir, opsPath], { encoding: 'utf8' });

/** a file's pixels as the Node canvas decodes them — one decoder for both sides */
const pixelsOf = async (file) => {
  const img = await loadImage(file);
  const cv = createCanvas(img.width, img.height);
  const x = cv.getContext('2d');
  x.drawImage(img, 0, 0);
  return x.getImageData(0, 0, img.width, img.height).data;
};

let failed = 0;
let passed = 0;

/** one op through both engines on fresh copies: the same mask pixels, the same layer record */
async function same(op, maskFile, note, base = BASE) {
  const name = JSON.stringify(op.op ? op : op[0]).slice(0, 96);
  const a = join(TMP, `ts-${passed + failed}`);
  const b = join(TMP, `rs-${passed + failed}`);
  cpSync(base, a, { recursive: true });
  cpSync(base, b, { recursive: true });
  const ops = JSON.stringify([op], null, 1);
  writeFileSync(join(a, 'ops.json'), ops);
  writeFileSync(join(b, 'ops.json'), ops);
  const ts = tsApply(a, join(a, 'ops.json'));
  const rs = rsApply(b, join(b, 'ops.json'));
  const say = (ok, why) => { if (ok) { passed++; console.log(`  ok  ${note ?? name}`); } else { failed++; console.log(`FAIL  ${note ?? name}\n      ${why}`); } };
  if (ts.status !== 0 || rs.status !== 0) {
    say(false, `an engine refused — ts: ${(ts.stderr || ts.stdout).trim().slice(0, 160)} | rust: ${(rs.stderr || rs.stdout).trim().slice(0, 160)}`);
    return;
  }
  const [pa, pb] = await Promise.all([pixelsOf(join(a, maskFile)), pixelsOf(join(b, maskFile))]);
  let differ = 0;
  const n = Math.min(pa.length, pb.length);
  for (let i = 0; i < n; i++) if (pa[i] !== pb[i]) differ++;
  const la = JSON.parse(readFileSync(join(a, 'manifest.json'), 'utf8')).layers;
  const lb = JSON.parse(readFileSync(join(b, 'manifest.json'), 'utf8')).layers;
  const recordSame = JSON.stringify(la) === JSON.stringify(lb);
  say(differ === 0 && pa.length === pb.length && recordSame, `${differ} of ${n} bytes differ (sizes ${pa.length} / ${pb.length}); layer records ${recordSame ? 'agree' : `differ: ${JSON.stringify(la)} vs ${JSON.stringify(lb)}`}`);
}

/** an op both engines refuse */
function refused(op, pattern, note) {
  const a = join(TMP, `ts-x${refused.n++}`);
  const b = join(TMP, `rs-x${refused.n++}`);
  cpSync(BASE, a, { recursive: true });
  cpSync(BASE, b, { recursive: true });
  writeFileSync(join(a, 'ops.json'), JSON.stringify([op]));
  writeFileSync(join(b, 'ops.json'), JSON.stringify([op]));
  const ts = tsApply(a, join(a, 'ops.json'));
  const rs = rsApply(b, join(b, 'ops.json'));
  const tsMsg = `${ts.stdout}${ts.stderr}`;
  const rsMsg = `${rs.stdout}${rs.stderr}`;
  const ok = ts.status !== 0 && rs.status !== 0 && pattern.test(tsMsg) && pattern.test(rsMsg);
  if (ok) { passed++; console.log(`  ok  refused on both — ${note}`); } else { failed++; console.log(`FAIL  ${note}\n      ts exit ${ts.status}: ${tsMsg.trim().slice(0, 160)}\n      rust exit ${rs.status}: ${rsMsg.trim().slice(0, 160)}`); }
}
refused.n = 0;

console.log('refineMask: TS against Rust');
await same({ op: 'refineMask', id: 'photo', expand: 3 }, 'images/photo.mask.png', 'expand +3');
await same({ op: 'refineMask', id: 'photo', expand: -4 }, 'images/photo.mask.png', 'contract 4');
await same({ op: 'refineMask', id: 'photo', smooth: 3 }, 'images/photo.mask.png', 'smooth 3 (open + close)');
await same({ op: 'refineMask', id: 'photo', shiftEdge: -2, contrast: 2.5 }, 'images/photo.mask.png', 'shift edge −2, contrast 2.5');
await same({ op: 'refineMask', id: 'photo', feather: 5 }, 'images/photo.mask.png', 'feather 5');
await same({ op: 'refineMask', id: 'photo', smooth: 2, shiftEdge: 3, contrast: 1.8, feather: 6 }, 'images/photo.mask.png', 'the chain: smooth, shift, contrast, feather');
await same({ op: 'refineMask', id: 'photo', guided: { radius: 6, edgeThreshold: 120 } }, 'images/photo.mask.png', 'guided feather over the step and the slab');
await same({ op: 'refineMask', id: 'photo', snap: { radius: 6, edgeThreshold: 100 } }, 'images/photo.mask.png', 'snap onto the step');
await same({ op: 'refineMask', id: 'photo', feather: 4, guided: { radius: 8 }, snap: { radius: 5 }, invert: true }, 'images/photo.mask.png', 'everything, thresholds defaulted, inverted');
await same({ op: 'refineMask', id: 'cut', feather: 3 }, 'images/cut.mask.png', 'no mask: starts from the layer’s own transparency, writes the mask');
await same({ op: 'refineMask', id: 'photo', expand: 2.5 }, 'images/photo.mask.png', 'a fractional radius rounds the TS way');
await same({ op: 'refineMask', id: 'photo', smooth: 0.5, feather: 1.5 }, 'images/photo.mask.png', 'fractional smooth and feather');

// the same passes on a photograph at a real size, where every kind of edge is present
const PORTRAIT = join(repo, 'demo', 'portrait.compo', 'images');
if (existsSync(join(PORTRAIT, 'photo-base.png')) && existsSync(join(PORTRAIT, 'hair.region.png'))) {
  const BIG = join(TMP, 'big');
  mkdirSync(join(BIG, 'images'), { recursive: true });
  cpSync(join(PORTRAIT, 'photo-base.png'), join(BIG, 'images', 'photo.png'));
  const bm = await loadImage(join(PORTRAIT, 'hair.region.png'));
  const bcv = createCanvas(bm.width, bm.height);
  const bx = bcv.getContext('2d');
  bx.filter = 'blur(6px)';
  bx.drawImage(bm, 0, 0);
  writeFileSync(join(BIG, 'images', 'photo.mask.png'), bcv.toBuffer('image/png'));
  writeFileSync(join(BIG, 'manifest.json'), JSON.stringify({ format: 'compo-project', version: 13, canvas: { width: bm.width, height: bm.height }, layers: [{ id: 'photo', kind: 'image', imageFile: 'images/photo.png', madeBy: 'agent', mask: { file: 'images/photo.mask.png', enabled: true, linked: true } }] }));
  await same({ op: 'refineMask', id: 'photo', guided: { radius: 12, edgeThreshold: 100 } }, 'images/photo.mask.png', 'a photograph: guided feather 12', BIG);
  await same({ op: 'refineMask', id: 'photo', snap: { radius: 9, edgeThreshold: 90 } }, 'images/photo.mask.png', 'a photograph: snap 9', BIG);
  await same({ op: 'refineMask', id: 'photo', smooth: 4, shiftEdge: -3, contrast: 2.2, feather: 9, expand: 2 }, 'images/photo.mask.png', 'a photograph: the whole chain', BIG);
}

refused({ op: 'refineMask', id: 'photo' }, /nothing to do/, 'nothing asked for');
refused({ op: 'refineMask', id: 'photo', expand: 600 }, /refineMask expand: expected -500\.\.500/, 'expand out of range');
refused({ op: 'refineMask', id: 'photo', contrast: 0 }, /refineMask contrast: expected 1\.\.20/, 'contrast out of range');
refused({ op: 'refineMask', id: 'photo', guided: {} }, /refineMask guided\.radius: expected 1\.\.200/, 'a guided pass without its radius');
refused({ op: 'refineMask', id: 'photo', snap: { radius: 150 } }, /refineMask snap\.radius: expected 1\.\.100/, 'a snap radius out of range');
refused({ op: 'refineMask', id: 'grp', feather: 2 }, /a group carries no raster/, 'a group');
refused({ op: 'refineMask', id: 'nope', feather: 2 }, /nope/, 'a layer that is not there');

console.log(`refine-mask parity: ${passed} passed, ${failed} failed`);
rmSync(TMP, { recursive: true, force: true });
process.exit(failed ? 1 : 0);
