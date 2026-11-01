/**
 * rust-lens-parity — the lens single-op gate: each correction part
 * (vignette / distortion / TCA / full chain) runs through both engines on a
 * fresh project and the edited layer image must be 0-delta.
 *
 * Run: node scripts/rust-lens-parity.mjs
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { deflateSync, inflateSync } from 'node:zlib';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCanvas } from '@napi-rs/canvas';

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

// horizontal color bands + a smooth column gradient: distortion warps the
// bands, TCA splits their edges, vignette modulates the gradient — each
// part gets something to chew on
function makePhoto(w, h) {
  const cv = createCanvas(w, h);
  const x = cv.getContext('2d');
  for (let y = 0; y < h; y += 4) {
    x.fillStyle = `rgb(${(y * 13) % 256},${(y * 7 + 40) % 256},${(y * 3 + 200) % 256})`;
    x.fillRect(0, y, w, 4);
  }
  const grad = x.createLinearGradient(0, 0, w, 0);
  grad.addColorStop(0, 'rgba(255,255,255,0)');
  grad.addColorStop(1, 'rgba(255,255,255,0.35)');
  x.fillStyle = grad;
  x.fillRect(0, 0, w, h);
  return cv.toBuffer('image/png');
}

// rows of varying alpha — exercises the canvas premul/unpm roundtrips the
// TS op rides through getImageData/putImageData (invisible at a=255)
function makePhotoSemi(w, h) {
  const cv = createCanvas(w, h);
  const x = cv.getContext('2d');
  for (let y = 0; y < h; y += 2) {
    const a = ((y * 5) % 256) / 255;
    x.fillStyle = `rgba(${(y * 13) % 256},${(y * 7 + 40) % 256},${(y * 3 + 200) % 256},${a})`;
    x.fillRect(0, y, w, 2);
  }
  return cv.toBuffer('image/png');
}

// a canvas-encoded PNG only holds roundtrip FIXED POINTS, which hides the
// boundary loss; a handcrafted raw PNG carries arbitrary (c, a) pairs —
// half of them are not fixed points, so the measured tables must fire
function makePhotoRaw(w, h) {
  const pix = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      pix[i] = (x * 7 + y * 3) & 255;
      pix[i + 1] = (x * 2 + y * 11) & 255;
      pix[i + 2] = (x * 5 + y * 13 + 90) & 255;
      pix[i + 3] = (y * 5 + (x >> 4)) & 255;
    }
  }
  return rawPng(pix, w, h);
}

function rawPng(pix, w, h) {
  const crcTable = [];
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crcTable[n] = c >>> 0;
  }
  const crc32 = (buf) => {
    let c = 0xffffffff;
    for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = 6;
  const rows = Buffer.alloc(h * (w * 4 + 1));
  for (let y = 0; y < h; y++) pix.copy(rows, y * (w * 4 + 1) + 1, y * w * 4, (y + 1) * w * 4);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0)),
  ]);
}

function makeProject(dir) {
  mkdirSync(join(dir, 'images'), { recursive: true });
  writeFileSync(join(dir, 'photo.png'), makePhoto(400, 300));
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({
    format: 'compo-project', version: 3,
    canvas: { width: 400, height: 300 },
    layers: [],
  }) + '\n');
}

const MODEL = 'Canon EF-M 18-55mm f/3.5-5.6 IS STM';
const CASES = [
  { name: 'vignette only', op: { op: 'applyLensProfile', id: 'bg', model: MODEL, focal: 35, parts: { distortion: false, tca: false } } },
  { name: 'distortion only', op: { op: 'applyLensProfile', id: 'bg', model: MODEL, focal: 35, parts: { vignette: false, tca: false } } },
  { name: 'tca only', op: { op: 'applyLensProfile', id: 'bg', model: MODEL, focal: 35, parts: { vignette: false, distortion: false } } },
  { name: 'full chain @35mm', op: { op: 'applyLensProfile', id: 'bg', model: MODEL, focal: 35 } },
  { name: 'mid-focal default (interpolated)', op: { op: 'applyLensProfile', id: 'bg', model: MODEL } },
  { name: 'focal below range (clamped)', op: { op: 'applyLensProfile', id: 'bg', model: MODEL, focal: 10 } },
  { name: 'focal above range (clamped)', op: { op: 'applyLensProfile', id: 'bg', model: MODEL, focal: 90 } },
  { name: 'semi-alpha full chain', semi: true, op: { op: 'applyLensProfile', id: 'bg', model: MODEL, focal: 35 } },
  { name: 'semi-alpha vignette only', semi: true, op: { op: 'applyLensProfile', id: 'bg', model: MODEL, focal: 50, parts: { distortion: false, tca: false } } },
  { name: 'semi-alpha tca only', semi: true, op: { op: 'applyLensProfile', id: 'bg', model: MODEL, focal: 24, parts: { vignette: false, distortion: false } } },
  { name: 'raw semi-alpha full chain', raw: true, op: { op: 'applyLensProfile', id: 'bg', model: MODEL, focal: 35 } },
  { name: 'raw semi-alpha distortion only', raw: true, op: { op: 'applyLensProfile', id: 'bg', model: MODEL, focal: 28, parts: { vignette: false, tca: false } } },
];

const T = mkdtempSync(join(tmpdir(), 'compo-lens-'));
let fail = 0;
try {
  for (const c of CASES) {
    const a = join(T, 'ts-proj');
    const b = join(T, 'rs-proj');
    makeProject(a); makeProject(b);
    writeFileSync(join(a, 'manifest.json'), JSON.stringify({
      format: 'compo-project', version: 3,
      canvas: { width: 400, height: 300 },
      layers: [{ id: 'bg', kind: 'image', name: 'bg', imageFile: 'images/bg.png', opacity: 1, visible: true }],
    }) + '\n');
    writeFileSync(join(b, 'manifest.json'), JSON.stringify({
      format: 'compo-project', version: 3,
      canvas: { width: 400, height: 300 },
      layers: [{ id: 'bg', kind: 'image', name: 'bg', imageFile: 'images/bg.png', opacity: 1, visible: true }],
    }) + '\n');
    mkdirSync(join(a, 'images'), { recursive: true });
    mkdirSync(join(b, 'images'), { recursive: true });
    const photo = c.raw ? makePhotoRaw(400, 300) : c.semi ? makePhotoSemi(400, 300) : makePhoto(400, 300);
    writeFileSync(join(a, 'images', 'bg.png'), photo);
    writeFileSync(join(b, 'images', 'bg.png'), photo);

    const opsFile = join(T, 'op.json');
    writeFileSync(opsFile, JSON.stringify([c.op]));
    let tsErr = '', rsErr = '';
    try { tsCli(['apply', a, opsFile]); } catch (e) { tsErr = e.message; }
    try { rustCli(['apply', b, opsFile]); } catch (e) { rsErr = e.message; }
    if (tsErr || rsErr) {
      fail++;
      console.log(`FAIL  ${c.name}: ts ${tsErr ? 'threw' : 'ok'} / rs ${rsErr ? 'threw' : 'ok'}`);
      if (tsErr) console.error('  ts:', tsErr.split('\n')[0]);
      if (rsErr) console.error('  rs:', rsErr.split('\n')[0]);
      continue;
    }
    // compare the edited layer FILES byte-for-byte (a canvas decode would
    // run T_read over both sides and can collapse a real difference)
    const da = decodePngRaw(readFileSync(join(a, 'images', 'bg.png')));
    const db = decodePngRaw(readFileSync(join(b, 'images', 'bg.png')));
    if (da.length !== db.length) { fail++; console.log(`FAIL  ${c.name}: size mismatch`); continue; }
    let max = 0, n = 0;
    for (let i = 0; i < da.length; i++) { const d = Math.abs(da[i] - db[i]); if (d > max) max = d; if (d > 0) n++; }
    if (max === 0) console.log(`  ok  ${c.name}: 0 delta (raw bytes)`);
    else { fail++; console.log(`FAIL  ${c.name}: max ${max}/255 on ${n} channels`); }
  }
} finally {
  rmSync(T, { recursive: true, force: true });
}
console.log(fail === 0 ? '\nlens gate: PASS' : `\nlens gate: FAIL (${fail} case(s))`);
process.exit(fail === 0 ? 0 : 1);

/** Full PNG decode to straight RGBA bytes — 8-bit RGBA, any filter. */
function decodePngRaw(buf) {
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
  const pix = Buffer.alloc(w * h * 4);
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
    line.copy(pix, y * stride);
    prev = line;
  }
  return pix;
}
