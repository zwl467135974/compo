/**
 * rust-cmyk-parity — the native CMYK export gate (R6). The same project
 * exports through the TS engine (node src/cli.ts) and the native engine;
 * the TIFF / Adobe CMYK JPEG / print PDF must be byte-identical, and the
 * probe --cmyk ink readouts must agree. Run: node scripts/rust-cmyk-parity.mjs
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createCanvas } from '@napi-rs/canvas';
import { fileURLToPath } from 'node:url';

const repo = resolve(fileURLToPath(new URL('..', import.meta.url)));
const RUST = join(repo, 'engine-rs', 'target', 'release', 'compo-rs.exe');
if (!existsSync(RUST)) {
  console.log('building engine-rs …');
  const b = spawnSync('cargo', ['build', '--release', '--manifest-path', join(repo, 'engine-rs', 'Cargo.toml')], { stdio: 'inherit', shell: true });
  if (b.status !== 0) process.exit(1);
}

function tsCli(args) {
  const r = spawnSync(process.execPath, [join(repo, 'node_modules', 'tsx', 'dist', 'cli.mjs'), 'src/cli.ts', ...args], { cwd: repo, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`ts cli failed: ${r.stderr || r.stdout}`);
  return r.stdout;
}
function rustCli(args) {
  const r = spawnSync(RUST, args, { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`rust cli failed: ${r.stderr || r.stdout}`);
  return r.stdout;
}

let pass = 0, failCount = 0;
const root = mkdtempSync(join(tmpdir(), 'compo-cmyk-'));

// a photo gradient + a semi-transparent overlay: the flatten-over-white
// path and the B2A separation both see non-trivial pixels
const dir = join(root, 'proj');
mkdirSync(join(dir, 'images'), { recursive: true });
const W = 400, H = 300;
{
  const cv = createCanvas(W, H);
  const x = cv.getContext('2d');
  for (let y = 0; y < H; y++) {
    for (let gx = 0; gx < 4; gx++) {
      x.fillStyle = `rgb(${(y * 7 + gx * 61) % 256},${(y * 3 + gx * 127) % 256},${(y * 11 + gx * 29) % 256})`;
      x.fillRect(Math.floor((gx * W) / 4), y, Math.ceil(W / 4), 1);
    }
  }
  writeFileSync(join(dir, 'images', 'photo.png'), cv.toBuffer('image/png'));
  const d = createCanvas(200, 200);
  const dx = d.getContext('2d');
  dx.fillStyle = 'rgba(30, 120, 220, 0.6)';
  dx.fillRect(0, 0, 200, 200);
  writeFileSync(join(dir, 'images', 'over.png'), d.toBuffer('image/png'));
}
writeFileSync(join(dir, 'manifest.json'), JSON.stringify({
  format: 'compo-project', version: 3, canvas: { width: W, height: H },
  layers: [
    { id: 'bg', kind: 'image', name: 'bg', imageFile: 'images/photo.png', opacity: 1 },
    { id: 'ov', kind: 'image', name: 'ov', imageFile: 'images/over.png', opacity: 1, transform: { x: 100, y: 50, width: 200, height: 200 } },
  ],
}) + '\n');

for (const [flag, ext] of [['--cmyk', '.tif'], ['--cmyk-jpeg', '.jpg'], ['--pdf-cmyk', '.pdf']]) {
  try {
    tsCli(['render', dir, '-o', join(dir, `ts${ext}`), flag]);
    rustCli(['render', dir, '-o', join(dir, `rs${ext}`), flag]);
    const a = readFileSync(join(dir, `rs${ext}`));
    const b = readFileSync(join(dir, `ts${ext}`));
    const ok = a.equals(b);
    if (ok) pass++; else failCount++;
    console.log(`  ${ok ? 'ok' : 'FAIL'}  render ${flag}: rs ${a.length} B · ts ${b.length} B — ${ok ? 'byte-identical' : 'DIFFER'}`);
  } catch (e) {
    failCount++;
    console.log(`  FAIL  render ${flag}: ${e.message}`);
  }
}

// probe --cmyk: the ink percentages at three points agree
try {
  const rp = JSON.parse(rustCli(['probe', dir, '--at', '50,150', '--at', '200,150', '--at', '350,20', '--cmyk']));
  const tp = JSON.parse(tsCli(['probe', dir, '--at', '50,150', '--at', '200,150', '--at', '350,20', '--cmyk']));
  let ok = true;
  for (let i = 0; i < rp.points.length; i++) {
    const a = rp.points[i].cmyk, b = tp.points[i].cmyk;
    for (const k of ['c', 'm', 'y', 'k']) {
      if (Math.abs(a[k] - b[k]) > 0.05) {
        ok = false;
        console.log(`  FAIL  probe --cmyk point ${i} ${k}: rs ${a[k]} vs ts ${b[k]}`);
      }
    }
  }
  if (ok) pass++; else failCount++;
  if (ok) console.log('  ok   probe --cmyk: ink percentages agree (±0.05%)');
} catch (e) {
  failCount++;
  console.log(`  FAIL  probe --cmyk: ${e.message}`);
}

rmSync(root, { recursive: true, force: true });
console.log(`\ncmyk export gate: ${failCount === 0 ? 'PASS' : 'FAIL'} (${pass}/${pass + failCount})`);
process.exit(failCount === 0 ? 0 : 1);
