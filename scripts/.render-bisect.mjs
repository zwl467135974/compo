// render bisect: build the ops-parity project once (TS engine), then render
// the SAME directory through both engines with layer-visibility variants.
// Files are byte-identical across engines now, so any delta is compose-path.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, cpSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCanvas, loadImage } from '@napi-rs/canvas';

const repo = resolve(fileURLToPath(new URL('..', import.meta.url)));
const RUST = join(repo, 'engine-rs', 'target', 'release', 'compo-rs.exe');
const tsCli = (args) => { const r = spawnSync(process.execPath, [join(repo, 'node_modules', 'tsx', 'dist', 'cli.mjs'), 'src/cli.ts', ...args], { cwd: repo, encoding: 'utf8' }); if (r.status !== 0) throw new Error(`ts: ${r.stderr || r.stdout}`); };
const rustCli = (args) => { const r = spawnSync(RUST, args, { encoding: 'utf8' }); if (r.status !== 0) throw new Error(`rust: ${r.stderr || r.stdout}`); };
function makePhoto(w, h) { const cv = createCanvas(w, h); const x = cv.getContext('2d'); for (let y = 0; y < h; y += 4) { x.fillStyle = `rgb(${(y * 13) % 256},${(y * 7 + 40) % 256},${(y * 3 + 200) % 256})`; x.fillRect(0, y, w, 4); } return cv.toBuffer('image/png'); }
function makeProject(dir) { mkdirSync(join(dir, 'images'), { recursive: true }); writeFileSync(join(dir, 'photo.png'), makePhoto(400, 300)); writeFileSync(join(dir, 'photo2.png'), makePhoto(400, 300)); writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ format: 'compo-project', version: 3, canvas: { width: 400, height: 300 }, layers: [] }) + '\n'); }
const h = readFileSync(join(repo, 'scripts/rust-ops-parity.mjs'), 'utf8');
const batch = eval(h.slice(h.indexOf('const BATCH = ') + 14, h.indexOf('\n];') + 3));
const withSrc = (b, dir) => JSON.parse(JSON.stringify(b).replaceAll('SRC/', dir.replaceAll('\\', '/') + '/'));
async function pix(p) { const img = await loadImage(readFileSync(p)); const c = createCanvas(img.width, img.height); const x = c.getContext('2d'); x.drawImage(img, 0, 0); return x.getImageData(0, 0, img.width, img.height).data; }

const T = mkdtempSync(join(tmpdir(), 'render-bisect-'));
try {
  const a = join(T, 'proj'); makeProject(a);
  writeFileSync(join(T, 'ops.json'), JSON.stringify(withSrc(batch, a)));
  tsCli(['apply', a, join(T, 'ops.json')]);
  const base = JSON.parse(readFileSync(join(a, 'manifest.json'), 'utf8'));
  console.log('layers:', base.layers.map((l) => `${l.id}(${l.kind}${l.blendMode ? ',' + l.blendMode : ''}${l.opacity !== undefined ? ',op=' + l.opacity : ''}${l.mask ? ',mask' : ''}${l.transform ? ',T' : ''})`).join('  '));
  const variants = {
    'all': () => true,
    'bg only': (l) => l.id === 'bg',
    'bg+adjust': (l) => l.id === 'bg' || l.id === 'adjust',
    'top only': (l) => l.id === 'top',
    'top only, no mask': (l) => l.id === 'top',
    'top only, no mask, opacity 1, normal': (l) => l.id === 'top',
  };
  for (const [name, keep] of Object.entries(variants)) {
    const v = join(T, 'v'); rmSync(v, { recursive: true, force: true }); cpSync(a, v, { recursive: true });
    const m = JSON.parse(JSON.stringify(base));
    for (const l of m.layers) {
      l.visible = keep(l);
      if (name.includes('no mask') && l.id === 'top') delete l.mask;
      if (name.includes('opacity 1') && l.id === 'top') { l.opacity = 1; delete l.blendMode; }
    }
    writeFileSync(join(v, 'manifest.json'), JSON.stringify(m) + '\n');
    tsCli(['render', v, '-o', join(T, 'ts.png')]);
    rustCli(['render', v, '-o', join(T, 'rs.png')]);
    const da = await pix(join(T, 'ts.png')), db = await pix(join(T, 'rs.png'));
    let max = 0, n = 0, firstIdx = -1;
    for (let i = 0; i < da.length; i++) { const d = Math.abs(da[i] - db[i]); if (d > max) max = d; if (d) { n++; if (firstIdx < 0) firstIdx = i; } }
    const loc = firstIdx >= 0 ? ` first @ (${(firstIdx >> 2) % 400},${((firstIdx >> 2) / 400) | 0}) ch${firstIdx & 3} ts=${da[firstIdx]} rs=${db[firstIdx]}` : '';
    console.log(name.padEnd(40), max === 0 ? '0 delta' : `max ${max}/255 on ${n} ch${loc}`);
  }
} finally { rmSync(T, { recursive: true, force: true }); }
