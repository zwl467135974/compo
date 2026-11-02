/**
 * rust-gif-parity — the GIF staging gate (R2 remainder item 2). The same
 * .gif through addLayer.imageSource on both engines: identical manifests
 * (animation block, delayMs clamps, loopCount, v7 bump) and identical
 * frame PNGs (raw decoded pixels — the encoders differ, the pixels may not).
 *
 * Fixtures are handcrafted bytes (a local LZW encoder + block writer), not
 * encodeGif products — the TS encoder only ever writes full-frame
 * disposal-2 GIFs, while the decoder must survive interlace, disposal 3,
 * offscreen rects, out-of-table indices, truncated LZW and KwKwK codes.
 *
 * Run: node scripts/rust-gif-parity.mjs
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inflateSync } from 'node:zlib';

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

// ------------------------------------------------------------ gif builder
// (the lzw half of src/gif.ts — our own code, copied so the fixtures carry
// exactly the structures the decoder must survive)

function lzwEncode(indices, minCodeSize) {
  const clear = 1 << minCodeSize;
  const eoi = clear + 1;
  let codeSize = minCodeSize + 1;
  let next = eoi + 1;
  const dict = new Map();
  const out = [];
  let bitBuf = 0;
  let bitCnt = 0;
  const emit = (code) => {
    bitBuf |= code << bitCnt;
    bitCnt += codeSize;
    while (bitCnt >= 8) { out.push(bitBuf & 0xff); bitBuf >>>= 8; bitCnt -= 8; }
  };
  emit(clear);
  let prefix = indices[0];
  for (let i = 1; i < indices.length; i++) {
    const k = indices[i];
    const key = (prefix << 8) | k;
    const found = dict.get(key);
    if (found !== undefined) { prefix = found; continue; }
    emit(prefix);
    if (next < 4096) {
      dict.set(key, next);
      if (next === 1 << codeSize && codeSize < 12) codeSize++;
      next++;
    } else {
      emit(clear); dict.clear(); next = eoi + 1; codeSize = minCodeSize + 1;
    }
    prefix = k;
  }
  emit(prefix);
  emit(eoi);
  if (bitCnt > 0) out.push(bitBuf & 0xff);
  return new Uint8Array(out);
}

function buildGif({ width, height, gct, loop, frames }) {
  const out = [];
  const byte = (v) => out.push(v & 0xff);
  const str = (s) => { for (const ch of s) byte(ch.charCodeAt(0)); };
  const emitTable = (table) => { for (const c of table) { byte(c[0]); byte(c[1]); byte(c[2]); } };
  str('GIF89a');
  byte(width); byte(width >> 8); byte(height); byte(height >> 8);
  if (gct) {
    byte(0x80 | (Math.log2(gct.length) - 1)); byte(0); byte(0);
    emitTable(gct);
  } else { byte(0); byte(0); byte(0); }
  if (loop !== undefined) {
    byte(0x21); byte(0xff); byte(11); str('NETSCAPE2.0');
    byte(3); byte(1); byte(loop); byte(loop >> 8); byte(0);
  }
  for (const f of frames) {
    if (f.gce) {
      byte(0x21); byte(0xf9);
      byte(4);
      byte(((f.gce.disposal ?? 0) << 2) | (f.gce.transIdx !== undefined ? 1 : 0));
      byte(f.gce.delayCs ?? 0); byte((f.gce.delayCs ?? 0) >> 8);
      byte(f.gce.transIdx ?? 0);
      byte(0);
    }
    byte(0x2c);
    byte(f.ix); byte(f.ix >> 8); byte(f.iy); byte(f.iy >> 8);
    byte(f.iw); byte(f.iw >> 8); byte(f.ih); byte(f.ih >> 8);
    const table = f.localTable ?? null;
    if (table) {
      byte(0x80 | (f.interlace ? 0x40 : 0) | (Math.log2(table.length) - 1));
      emitTable(table);
    } else {
      byte(f.interlace ? 0x40 : 0);
    }
    const minCodeSize = f.minCodeSize ?? Math.max(2, Math.log2((table ?? gct).length));
    byte(minCodeSize);
    const lzw = lzwEncode(f.indices, minCodeSize);
    if (f.truncLzw) {
      // cut the stream mid-data but keep valid sub-block framing: a short
      // first block, then the terminator — the decoder must fill with 0
      const cut = Math.max(1, Math.floor(lzw.length * f.truncLzw));
      byte(Math.min(255, cut));
      for (let k = 0; k < Math.min(255, cut); k++) byte(lzw[k]);
      byte(0);
    } else {
      for (let at = 0; at < lzw.length; at += 255) {
        const n = Math.min(255, lzw.length - at);
        byte(n);
        for (let k = 0; k < n; k++) byte(lzw[at + k]);
      }
      byte(0);
    }
  }
  byte(0x3b);
  return Buffer.from(out);
}

// ------------------------------------------------------------ fixtures

const pal = (n) => Array.from({ length: n }, (_, i) => [(i * 37) % 256, (i * 73 + 40) % 256, (i * 29 + 200) % 256]);
const ramp = (n, mod) => Array.from({ length: n }, (_, i) => i % mod);

const FIXTURES = [
  ['multi', buildGif({
    width: 24, height: 18, gct: pal(8), loop: 0,
    frames: [
      { ix: 0, iy: 0, iw: 24, ih: 18, indices: ramp(24 * 18, 8), gce: { delayCs: 0 } },          // 0cs → 100ms
      { ix: 2, iy: 3, iw: 18, ih: 12, indices: ramp(18 * 12, 8).map((v) => (v === 5 ? 5 : v)), gce: { delayCs: 1, disposal: 2, transIdx: 5 } }, // 1cs → 10 → clamp 20
      { ix: 0, iy: 0, iw: 24, ih: 18, indices: ramp(24 * 18, 7), gce: { delayCs: 3, disposal: 0 } }, // 3cs → 30ms
      { ix: 5, iy: 5, iw: 10, ih: 8, indices: ramp(80, 4) },                                      // no GCE → 100ms
    ],
  })],
  ['interlace', buildGif({
    width: 24, height: 18,
    frames: [{ ix: 0, iy: 0, iw: 24, ih: 18, interlace: true, localTable: pal(4), indices: ramp(24 * 18, 4) }],
  })],
  ['disposal3', buildGif({
    width: 20, height: 14, gct: pal(8), loop: 2,
    frames: [
      { ix: 0, iy: 0, iw: 20, ih: 14, indices: ramp(280, 8), gce: { delayCs: 2 } },
      { ix: 6, iy: 4, iw: 8, ih: 6, indices: new Array(48).fill(3), gce: { delayCs: 2, disposal: 3 } }, // canvas restores after capture
      { ix: 0, iy: 0, iw: 4, ih: 2, indices: [1, 2, 2, 1, 0, 0, 0, 0].slice(0, 8), gce: { delayCs: 2 } },
    ],
  })],
  ['clip', buildGif({
    width: 20, height: 10, loop: 7,
    frames: [{
      ix: 15, iy: 6, iw: 12, ih: 9,                    // runs past the right/bottom edge
      localTable: pal(4), minCodeSize: 2,
      indices: ramp(12 * 9, 7),                        // indices 4..6 sit beyond the 4-entry table → skipped
      gce: { delayCs: 4, transIdx: 2 },
    }, {
      ix: 0, iy: 0, iw: 20, ih: 10, localTable: pal(4), indices: ramp(200, 4), gce: { delayCs: 4, disposal: 2 },
    }],
  })],
  ['kwkwk', buildGif({
    width: 16, height: 8, gct: pal(4), loop: 7,
    frames: [
      { ix: 0, iy: 0, iw: 16, ih: 8, indices: ramp(128, 2), gce: { delayCs: 2 } }, // 0,1,0,1… forces KwKwK codes
      { ix: 0, iy: 0, iw: 16, ih: 8, indices: ramp(128, 2).map((v) => 1 - v), gce: { delayCs: 2 } },
    ],
  })],
  ['trunc', buildGif({
    width: 16, height: 8, gct: pal(4),
    frames: [{ ix: 0, iy: 0, iw: 16, ih: 8, indices: ramp(128, 4), truncLzw: 0.4, gce: { delayCs: 1 } }],
  })],
  ['single', buildGif({
    width: 12, height: 10, gct: pal(4),
    frames: [{ ix: 0, iy: 0, iw: 12, ih: 10, indices: ramp(120, 4), gce: { delayCs: 5 } }],
  })],
];
const NEGATIVES = [
  ['no-frames', buildGif({ width: 8, height: 8, gct: pal(4), frames: [] })],
];

// ------------------------------------------------------------ the gate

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

const T = mkdtempSync(join(tmpdir(), 'compo-gif-'));
let pass = true;
try {
  const src = join(T, 'src');
  mkdirSync(src, { recursive: true });
  for (const [name, bytes] of FIXTURES) writeFileSync(join(src, name + '.gif'), bytes);
  for (const [name, bytes] of NEGATIVES) writeFileSync(join(src, name + '.gif'), bytes);

  for (const [name] of FIXTURES) {
    const a = join(T, name + '-ts');
    const b = join(T, name + '-rs');
    for (const d of [a, b]) {
      mkdirSync(join(d, 'images'), { recursive: true });
      writeFileSync(join(d, 'manifest.json'), JSON.stringify({
        format: 'compo-project', version: 3, canvas: { width: 400, height: 300 }, layers: [],
      }) + '\n');
    }
    const gifRel = (join(src, name + '.gif').replaceAll('\\', '/'));
    const ops = [{ op: 'addLayer', layer: { id: 'g', kind: 'image' }, imageSource: gifRel }];
    writeFileSync(join(T, 'ops.json'), JSON.stringify(ops));
    tsCli(['apply', a, join(T, 'ops.json')]);
    rustCli(['apply', b, join(T, 'ops.json')]);

    const ma = JSON.parse(readFileSync(join(a, 'manifest.json'), 'utf8'));
    const mb = JSON.parse(readFileSync(join(b, 'manifest.json'), 'utf8'));
    if (JSON.stringify(ma) !== JSON.stringify(mb)) {
      console.error(`FAIL  ${name}: manifests differ`);
      console.error('  ts:', JSON.stringify(ma.layers[0]));
      console.error('  rs:', JSON.stringify(mb.layers[0]));
      pass = false;
      continue;
    }
    const anim = ma.layers[0].animation;
    const frames = readdirSync(join(a, 'images')).filter((f) => f.startsWith('g.f')).sort();
    let diffs = 0;
    for (const f of frames) {
      const pa = decodePngRaw(readFileSync(join(a, 'images', f)));
      const pb = existsSync(join(b, 'images', f)) ? decodePngRaw(readFileSync(join(b, 'images', f))) : null;
      if (!pb) { console.error(`FAIL  ${name}: images/${f} missing on the rust side`); diffs++; continue; }
      if (pa.px.length !== pb.px.length) { console.error(`FAIL  ${name}: images/${f} size differs`); diffs++; continue; }
      for (let i = 0; i < pa.px.length; i++) if (pa.px[i] !== pb.px[i]) { diffs++; console.error(`FAIL  ${name}: images/${f} first diff @ byte ${i}`); break; }
    }
    const animOk = anim ? `animation ${anim.frames.length}f loop ${anim.loopCount} delays [${anim.frames.map((x) => x.delayMs).join(',')}]` : 'no animation block';
    if (diffs === 0) console.log(`  ok  ${name}: manifest identical, ${frames.length} frame PNGs 0 delta (${animOk})`);
    else pass = false;
  }

  // both engines must refuse the corrupt fixture identically (non-zero exit)
  for (const [name] of NEGATIVES) {
    const d = join(T, name + '-x');
    mkdirSync(join(d, 'images'), { recursive: true });
    writeFileSync(join(d, 'manifest.json'), JSON.stringify({
      format: 'compo-project', version: 3, canvas: { width: 400, height: 300 }, layers: [],
    }) + '\n');
    const ops = [{ op: 'addLayer', layer: { id: 'g', kind: 'image' }, imageSource: join(src, name + '.gif').replaceAll('\\', '/') }];
    writeFileSync(join(T, 'ops-neg.json'), JSON.stringify(ops));
    const ta = spawnSync(process.execPath, [join(repo, 'node_modules', 'tsx', 'dist', 'cli.mjs'), 'src/cli.ts', 'apply', d, join(T, 'ops-neg.json')], { cwd: repo, encoding: 'utf8' });
    const tb = spawnSync(RUST, ['apply', d, join(T, 'ops-neg.json')], { encoding: 'utf8' });
    if (ta.status !== 0 && tb.status !== 0) {
      console.log(`  ok  ${name}: both engines refuse (ts: ${String(ta.stderr || ta.stdout).trim().slice(0, 60)}…)`);
    } else {
      console.error(`FAIL  ${name}: ts exit ${ta.status}, rust exit ${tb.status} — must both refuse`);
      pass = false;
    }
  }

  // one animated layer through render — the still is frames[0]
  {
    const a = join(T, 'multi-ts');
    const b = join(T, 'multi-rs');
    tsCli(['render', a, '-o', join(T, 'ts.png')]);
    rustCli(['render', b, '-o', join(T, 'rs.png')]);
    const pa = decodePngRaw(readFileSync(join(T, 'ts.png')));
    const pb = decodePngRaw(readFileSync(join(T, 'rs.png')));
    let bad = 0;
    if (pa.px.length !== pb.px.length) bad = 1;
    else for (let i = 0; i < pa.px.length; i++) if (pa.px[i] !== pb.px[i]) { bad++; break; }
    if (bad === 0) console.log('  ok  render of the animated layer (still = f0): 0 delta');
    else { console.error('FAIL  render of the animated layer differs'); pass = false; }
  }

  // ------------------------------------------------ gif ENCODE (R6): the
  // animated project through each engine's full GIF render path — the tree
  // walk is already bit-identical (gates above), so encodeGif must emit
  // byte-identical GIF89a files.
  for (const [label, projectName] of [['multi', 'multi'], ['over-gradient', null]]) {
    let aDir, bDir;
    if (projectName) {
      aDir = join(T, projectName + '-ts'); bDir = join(T, projectName + '-rs');
    } else {
      // photo layer over the animation: richer palettes through median cut
      aDir = join(T, 'grad-ts'); bDir = join(T, 'grad-rs');
      for (const d of [aDir, bDir]) {
        mkdirSync(join(d, 'images'), { recursive: true });
        writeFileSync(join(d, 'manifest.json'), JSON.stringify({
          format: 'compo-project', version: 3, canvas: { width: 120, height: 90 }, layers: [],
        }) + '\n');
      }
      const gifRel = join(src, 'multi.gif').replaceAll('\\', '/');
      const ops = [
        { op: 'addLayer', layer: { id: 'g', kind: 'image' }, imageSource: gifRel },
        { op: 'addLayer', layer: { id: 'ph', kind: 'image' }, imageSource: gifRel }, // second animated layer stays at pick 0
      ];
      writeFileSync(join(T, 'ops-grad.json'), JSON.stringify(ops));
      tsCli(['apply', aDir, join(T, 'ops-grad.json')]);
      rustCli(['apply', bDir, join(T, 'ops-grad.json')]);
    }
    tsCli(['render', aDir, '-o', join(T, label + '-ts.gif')]);
    rustCli(['render', bDir, '-o', join(T, label + '-rs.gif')]);
    const ta = readFileSync(join(T, label + '-ts.gif'));
    const tb = readFileSync(join(T, label + '-rs.gif'));
    if (ta.equals(tb)) {
      console.log(`  ok  gif encode ${label}: byte-identical (${ta.length} bytes)`);
    } else {
      console.error(`FAIL  gif encode ${label}: ${ta.length} vs ${tb.length} bytes`);
      let first = -1;
      for (let i = 0; i < Math.min(ta.length, tb.length); i++) if (ta[i] !== tb[i]) { first = i; break; }
      console.error(`      first diff @ byte ${first}`);
      pass = false;
    }
  }
} finally {
  rmSync(T, { recursive: true, force: true });
}
console.log(pass ? '\ngif staging gate: PASS' : '\ngif staging gate: FAIL');
process.exit(pass ? 0 : 1);
