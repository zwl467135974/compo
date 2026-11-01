/**
 * heal probe — reproduce the bisect scenario exactly: ops 1..29 of the
 * parity batch (through both engines, files identical after 29), then the
 * first heal op (content-aware). Saves both engines' top.warped.png and
 * reports channel-wise diff stats + which TS branch's output the TS op
 * result matches (patchFill vs spotHeal fallback).
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inflateSync } from 'node:zlib';
import { createCanvas } from '@napi-rs/canvas';

const repo = resolve(fileURLToPath(new URL('..', import.meta.url)));
const RUST = join(repo, 'engine-rs', 'target', 'release', 'compo-rs.exe');
const tsCli = (args) => {
  const r = spawnSync(process.execPath, [join(repo, 'node_modules', 'tsx', 'dist', 'cli.mjs'), 'src/cli.ts', ...args], { cwd: repo, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`ts: ${r.stderr || r.stdout}`);
};
const rustCli = (args) => {
  const r = spawnSync(RUST, args, { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`rust: ${r.stderr || r.stdout}`);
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
function makeProject(dir) {
  mkdirSync(join(dir, 'images'), { recursive: true });
  writeFileSync(join(dir, 'photo.png'), makePhoto(400, 300));
  writeFileSync(join(dir, 'photo2.png'), makePhoto(400, 300));
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({
    format: 'compo-project', version: 3, canvas: { width: 400, height: 300 }, layers: [],
  }) + '\n');
}
const h = readFileSync(join(repo, 'scripts/rust-ops-parity.mjs'), 'utf8');
const batch = eval(h.slice(h.indexOf('const BATCH = ') + 14, h.indexOf('\n];') + 3));
const withSrc = (b, dir) => JSON.parse(JSON.stringify(b).replaceAll('SRC/', dir.replaceAll('\\', '/') + '/'));
const OPS = batch.slice(0, 29); // up to and including warp
const HEAL = batch[32]; // heal@top content-aware seed 7

const T = mkdtempSync(join(tmpdir(), 'heal-probe-'));
const keep = process.argv[2];
try {
  const a = join(T, 'ts'), b = join(T, 'rs');
  makeProject(a); makeProject(b);
  writeFileSync(join(T, 'a.json'), JSON.stringify(withSrc(OPS, a)));
  writeFileSync(join(T, 'b.json'), JSON.stringify(withSrc(OPS, b)));
  tsCli(['apply', a, join(T, 'a.json')]);
  rustCli(['apply', b, join(T, 'b.json')]);
  copyFileSync(join(a, 'images', 'top.warped.png'), join(T, 'warped-ts.png'));
  const sameInput = Buffer.compare(readFileSync(join(a, 'images', 'top.warped.png')), readFileSync(join(b, 'images', 'top.warped.png'))) === 0;
  console.log('inputs identical after ops 1..29 (top.warped.png):', sameInput);
  writeFileSync(join(T, 'h.json'), JSON.stringify(withSrc([HEAL], a)));
  writeFileSync(join(T, 'h2.json'), JSON.stringify(withSrc([HEAL], b)));
  tsCli(['apply', a, join(T, 'h.json')]);
  rustCli(['apply', b, join(T, 'h2.json')]);
  const pa = decodePngRaw(readFileSync(join(a, 'images', 'top.warped.png')));
  const pb = decodePngRaw(readFileSync(join(b, 'images', 'top.warped.png')));
  // channel-wise + location stats
  const stats = [0, 0, 0, 0]; // per channel: count of diffs
  const maxByCh = [0, 0, 0, 0];
  let n = 0;
  const region = { x0: 220, y0: 180, x1: 270, y1: 220 }; // heal rect 2
  const r1 = { x0: 100, y0: 100, x1: 160, y1: 145 };     // heal rect 1
  let inR = 0, outR = 0;
  for (let p = 0; p < pa.w * pa.h; p++) {
    for (let c = 0; c < 4; c++) {
      const d = Math.abs(pa.px[p * 4 + c] - pb.px[p * 4 + c]);
      if (d) { stats[c]++; n++; if (d > maxByCh[c]) maxByCh[c] = d; }
    }
    const x = p % pa.w, y = (p / pa.w) | 0;
    const inRect = (x >= r1.x0 && x < r1.x1 && y >= r1.y0 && y < r1.y1) || (x >= region.x0 && x < region.x1 && y >= region.y0 && y < region.y1);
    if (inRect) { for (let c = 0; c < 4; c++) if (pa.px[p * 4 + c] !== pb.px[p * 4 + c]) { inR++; break; } }
    else outR++;
  }
  console.log('diff pixels total:', n / 4 | 0, 'channels:', n);
  console.log('per-channel diff counts (r,g,b,a):', stats.join('/'), ' max:', maxByCh.join('/'));
  console.log('differing pixels inside heal rects:', inR, ' outside:', outR);
  if (keep) {
    copyFileSync(join(a, 'images', 'top.warped.png'), keep.replace('*', 'ts'));
    copyFileSync(join(b, 'images', 'top.warped.png'), keep.replace('*', 'rs'));
    copyFileSync(join(T, 'warped-ts.png'), keep.replace('*', 'in'));
    console.log('kept:', keep.replace('*', 'ts'), keep.replace('*', 'rs'), keep.replace('*', 'in'));
  }
} finally {
  if (!keep) rmSync(T, { recursive: true, force: true });
}

function decodePngRaw(buf) {
  let off = 8, w = 0, hh = 0; const idat = [];
  while (off < buf.length) {
    const len = buf.readUInt32BE(off); const type = buf.toString('ascii', off + 4, off + 8);
    if (type === 'IHDR') { w = buf.readUInt32BE(off + 8); hh = buf.readUInt32BE(off + 12); }
    if (type === 'IDAT') idat.push(buf.subarray(off + 8, off + 8 + len));
    off += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(idat)); const stride = w * 4, bpp = 4;
  const px = Buffer.alloc(w * hh * 4); let prev = Buffer.alloc(stride);
  for (let y = 0; y < hh; y++) {
    const f = raw[y * (stride + 1)]; const line = Buffer.from(raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)));
    for (let i = 0; i < stride; i++) {
      const A = i >= bpp ? line[i - bpp] : 0, B = prev[i], C = i >= bpp ? prev[i - bpp] : 0; let v = line[i];
      if (f === 1) v += A; else if (f === 2) v += B; else if (f === 3) v += (A + B) >> 1;
      else if (f === 4) { const p = A + B - C; const pa = Math.abs(p - A), pb = Math.abs(p - B), pc = Math.abs(p - C); v += pa <= pb && pa <= pc ? A : pb <= pc ? B : C; }
      line[i] = v & 255;
    }
    line.copy(px, y * stride); prev = line;
  }
  return { w, h: hh, px };
}
