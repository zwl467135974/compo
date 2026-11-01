import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCanvas } from '@napi-rs/canvas';
import { inflateSync } from 'node:zlib';
function dec(buf) { let off = 8, w = 0, hh = 0; const idat = []; while (off < buf.length) { const len = buf.readUInt32BE(off); const t = buf.toString('ascii', off + 4, off + 8); if (t === 'IHDR') { w = buf.readUInt32BE(off + 8); hh = buf.readUInt32BE(off + 12); } if (t === 'IDAT') idat.push(buf.subarray(off + 8, off + 8 + len)); off += 12 + len; } const raw = inflateSync(Buffer.concat(idat)); const s = w * 4, px = Buffer.alloc(w * hh * 4); let prev = Buffer.alloc(s); for (let y = 0; y < hh; y++) { const fl = raw[y * (s + 1)]; const line = Buffer.from(raw.subarray(y * (s + 1) + 1, (y + 1) * (s + 1))); for (let i = 0; i < s; i++) { const A = i >= 4 ? line[i - 4] : 0, B = prev[i], C = i >= 4 ? prev[i - 4] : 0; let v = line[i]; if (fl === 1) v += A; else if (fl === 2) v += B; else if (fl === 3) v += (A + B) >> 1; else if (fl === 4) { const p = A + B - C, pa = Math.abs(p - A), pb = Math.abs(p - B), pc = Math.abs(p - C); v += pa <= pb && pa <= pc ? A : pb <= pc ? B : C; } line[i] = v & 255; } line.copy(px, y * s); prev = line; } return { w, h: hh, px }; }
function makePhoto(w, h) { const cv = createCanvas(w, h); const x = cv.getContext('2d'); const g = x.createLinearGradient(0, 0, w, h); g.addColorStop(0, '#2a3a4a'); g.addColorStop(1, '#1a2430'); x.fillStyle = g; x.fillRect(0, 0, w, h); x.fillStyle = '#f2efe9'; x.beginPath(); x.ellipse(w*0.45, h*0.55, w*0.22, h*0.3, -0.2, 0, 6.3); x.fill(); x.fillStyle = '#ddd6c8'; x.fillRect(w*0.2, h*0.7, w*0.5, h*0.2); return cv.toBuffer('image/png'); }
const model = process.argv[2] || 'u2net';
const T = mkdtempSync(join(tmpdir(), 'mll-'));
mkdirSync(join(T, 'ts', 'images'), { recursive: true });
writeFileSync(join(T, 'ts', 'images', 'photo.png'), makePhoto(360, 300));
writeFileSync(join(T, 'ts', 'manifest.json'), JSON.stringify({ format: 'compo-project', version: 3, canvas: { width: 360, height: 300 }, layers: [{ id: 'p', kind: 'image', name: 'p', imageFile: 'images/photo.png', opacity: 1, visible: true }] }) + '\n');
const ts = spawnSync(process.execPath, ['node_modules/tsx/dist/cli.mjs', 'src/cli.ts', 'cut-subject', join(T, 'ts'), '--model', model], { encoding: 'utf8', maxBuffer: 1 << 24 });
if (ts.status) { console.log('ts fail', ts.stderr.split('\n')[0]); process.exit(1); }
const a = dec(readFileSync(join(T, 'ts', 'images', 'p.mask.png')));
for (const level of ['all', 'extended', 'basic', 'disable']) {
  const d = join(T, 'rs-' + level); mkdirSync(join(d, 'images'), { recursive: true });
  writeFileSync(join(d, 'images', 'photo.png'), makePhoto(360, 300));
  writeFileSync(join(d, 'manifest.json'), JSON.stringify({ format: 'compo-project', version: 3, canvas: { width: 360, height: 300 }, layers: [{ id: 'p', kind: 'image', name: 'p', imageFile: 'images/photo.png', opacity: 1, visible: true }] }) + '\n');
  const rs = spawnSync('engine-rs/target/release/compo-rs.exe', ['cut-subject', d, '--model', model], { encoding: 'utf8', env: { ...process.env, COMPO_ORT_LEVEL: level } });
  if (rs.status) { console.log(level, 'rs fail', rs.stderr.split('\n')[0]); continue; }
  const b = dec(readFileSync(join(d, 'images', 'p.mask.png')));
  let max = 0, n = 0;
  for (let i = 0; i < a.px.length; i += 4) { const dd = Math.abs(a.px[i] - b.px[i]); if (dd > max) max = dd; if (dd) n++; }
  console.log(model, 'level', level.padEnd(8), 'max', max, 'diff px', n);
}
