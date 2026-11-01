// op probe: apply ops 1..N of the parity batch through both engines, then
// dump per-channel diff stats + sample pixels for images/<file>.
// Usage: node scripts/.op-probe.mjs <N> <file> [keepDir]
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inflateSync } from 'node:zlib';
import { createCanvas } from '@napi-rs/canvas';

const repo = resolve(fileURLToPath(new URL('..', import.meta.url)));
const RUST = join(repo, 'engine-rs', 'target', 'release', 'compo-rs.exe');
const tsCli = (args) => { const r = spawnSync(process.execPath, [join(repo, 'node_modules', 'tsx', 'dist', 'cli.mjs'), 'src/cli.ts', ...args], { cwd: repo, encoding: 'utf8' }); if (r.status !== 0) throw new Error(`ts: ${r.stderr || r.stdout}`); };
const rustCli = (args) => { const r = spawnSync(RUST, args, { encoding: 'utf8' }); if (r.status !== 0) throw new Error(`rust: ${r.stderr || r.stdout}`); };
function makePhoto(w, h) { const cv = createCanvas(w, h); const x = cv.getContext('2d'); for (let y = 0; y < h; y += 4) { x.fillStyle = `rgb(${(y * 13) % 256},${(y * 7 + 40) % 256},${(y * 3 + 200) % 256})`; x.fillRect(0, y, w, 4); } return cv.toBuffer('image/png'); }
function makeProject(dir) { mkdirSync(join(dir, 'images'), { recursive: true }); writeFileSync(join(dir, 'photo.png'), makePhoto(400, 300)); writeFileSync(join(dir, 'photo2.png'), makePhoto(400, 300)); writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ format: 'compo-project', version: 3, canvas: { width: 400, height: 300 }, layers: [] }) + '\n'); }
const h = readFileSync(join(repo, 'scripts/rust-ops-parity.mjs'), 'utf8');
const batch = eval(h.slice(h.indexOf('const BATCH = ') + 14, h.indexOf('\n];') + 3));
const withSrc = (b, dir) => JSON.parse(JSON.stringify(b).replaceAll('SRC/', dir.replaceAll('\\', '/') + '/'));
function dec(buf) { let off = 8, w = 0, hh = 0; const idat = []; while (off < buf.length) { const len = buf.readUInt32BE(off); const t = buf.toString('ascii', off + 4, off + 8); if (t === 'IHDR') { w = buf.readUInt32BE(off + 8); hh = buf.readUInt32BE(off + 12); } if (t === 'IDAT') idat.push(buf.subarray(off + 8, off + 8 + len)); off += 12 + len; } const raw = inflateSync(Buffer.concat(idat)); const s = w * 4, px = Buffer.alloc(w * hh * 4); let prev = Buffer.alloc(s); for (let y = 0; y < hh; y++) { const f = raw[y * (s + 1)]; const line = Buffer.from(raw.subarray(y * (s + 1) + 1, (y + 1) * (s + 1))); for (let i = 0; i < s; i++) { const A = i >= 4 ? line[i - 4] : 0, B = prev[i], C = i >= 4 ? prev[i - 4] : 0; let v = line[i]; if (f === 1) v += A; else if (f === 2) v += B; else if (f === 3) v += (A + B) >> 1; else if (f === 4) { const p = A + B - C, pa = Math.abs(p - A), pb = Math.abs(p - B), pc = Math.abs(p - C); v += pa <= pb && pa <= pc ? A : pb <= pc ? B : C; } line[i] = v & 255; } line.copy(px, y * s); prev = line; } return { w, h: hh, px }; }

const N = Number(process.argv[2]), FILE = process.argv[3], KEEP = process.argv[4];
const T = mkdtempSync(join(tmpdir(), 'op-probe-'));
try {
  const a = join(T, 'ts'), b = join(T, 'rs');
  makeProject(a); makeProject(b);
  // ops 1..N-1 first (state), then op N alone so KEEP can hold the input too
  if (N > 1) {
    writeFileSync(join(T, 'a.json'), JSON.stringify(withSrc(batch.slice(0, N - 1), a)));
    writeFileSync(join(T, 'b.json'), JSON.stringify(withSrc(batch.slice(0, N - 1), b)));
    tsCli(['apply', a, join(T, 'a.json')]); rustCli(['apply', b, join(T, 'b.json')]);
  }
  let input = null;
  try { input = readFileSync(join(a, 'images', FILE)); } catch {}
  writeFileSync(join(T, 'a1.json'), JSON.stringify(withSrc([batch[N - 1]], a)));
  writeFileSync(join(T, 'b1.json'), JSON.stringify(withSrc([batch[N - 1]], b)));
  tsCli(['apply', a, join(T, 'a1.json')]); rustCli(['apply', b, join(T, 'b1.json')]);
  const pa = dec(readFileSync(join(a, 'images', FILE))), pb = dec(readFileSync(join(b, 'images', FILE)));
  console.log(`op ${N} ${JSON.stringify(batch[N - 1]).slice(0, 110)}`);
  console.log(`images/${FILE}: ${pa.w}x${pa.h}`);
  const cnt = [0, 0, 0, 0], mx = [0, 0, 0, 0]; const hist = {}; let first = [];
  let bothDir = [0, 0]; // ts>rs, ts<rs
  for (let p = 0; p < pa.w * pa.h; p++) {
    let diffHere = false;
    for (let c = 0; c < 4; c++) {
      const d = pa.px[p * 4 + c] - pb.px[p * 4 + c];
      if (d) { cnt[c]++; if (Math.abs(d) > mx[c]) mx[c] = Math.abs(d); hist[d] = (hist[d] || 0) + 1; diffHere = true; if (d > 0) bothDir[0]++; else bothDir[1]++; }
    }
    if (diffHere && first.length < 10) {
      const x = p % pa.w, y = (p / pa.w) | 0;
      first.push(`(${x},${y}) ts=[${Array.from(pa.px.subarray(p * 4, p * 4 + 4))}] rs=[${Array.from(pb.px.subarray(p * 4, p * 4 + 4))}]`);
    }
  }
  console.log('diff count per channel r/g/b/a:', cnt.join('/'), ' max:', mx.join('/'));
  console.log('signed delta histogram (ts-rs):', JSON.stringify(hist));
  console.log('direction ts>rs / ts<rs:', bothDir.join('/'));
  console.log('first diffs:'); for (const f of first) console.log('  ' + f);
  if (KEEP) { mkdirSync(KEEP, { recursive: true }); if (input) writeFileSync(join(KEEP, 'in.png'), input); copyFileSync(join(a, 'images', FILE), join(KEEP, 'ts.png')); copyFileSync(join(b, 'images', FILE), join(KEEP, 'rs.png')); copyFileSync(join(a, 'manifest.json'), join(KEEP, 'manifest.json')); console.log('kept in', KEEP); }
} finally { rmSync(T, { recursive: true, force: true }); }
