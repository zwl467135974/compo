// file-level per-op bisect: apply the batch one op at a time through both
// engines (same project dirs carry state), and after each op compare every
// images/*.png raw. Prints the first op where any file diverges + magnitude.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, readdirSync, existsSync } from 'node:fs';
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

const T = mkdtempSync(join(tmpdir(), 'file-bisect-'));
try {
  const a = join(T, 'ts'), b = join(T, 'rs');
  makeProject(a); makeProject(b);
  const only = process.argv[2] ? Number(process.argv[2]) : batch.length; // stop after N ops
  for (let n = 0; n < Math.min(only, batch.length); n++) {
    const op = batch[n];
    writeFileSync(join(T, 'a.json'), JSON.stringify(withSrc([op], a)));
    writeFileSync(join(T, 'b.json'), JSON.stringify(withSrc([op], b)));
    tsCli(['apply', a, join(T, 'a.json')]);
    rustCli(['apply', b, join(T, 'b.json')]);
    const files = readdirSync(join(a, 'images')).filter((f) => f.endsWith('.png')).sort();
    const report = [];
    for (const f of files) {
      if (!existsSync(join(b, 'images', f))) { report.push(`${f}:MISSING`); continue; }
      const pa = decodePngRaw(readFileSync(join(a, 'images', f))), pb = decodePngRaw(readFileSync(join(b, 'images', f)));
      if (pa.w !== pb.w || pa.h !== pb.h) { report.push(`${f}:SIZE`); continue; }
      let max = 0, cnt = 0;
      for (let i = 0; i < pa.px.length; i++) { const d = Math.abs(pa.px[i] - pb.px[i]); if (d > max) max = d; if (d) cnt++; }
      if (max) report.push(`${f}:${max}/${cnt}`);
    }
    const label = `${String(n + 1).padStart(2)} ${op.op}${op.tool ? ':' + op.tool : ''}${op.id ? '@' + op.id : ''}`;
    console.log(label.padEnd(34), report.length ? report.join('  ') : 'files identical');
  }
} finally {
  rmSync(T, { recursive: true, force: true });
}
