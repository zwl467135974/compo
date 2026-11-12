/**
 * timeline-parity — the Genesis gap-2 gate: one document carrying the v12
 * timeline (keyframed x/y tween, easing incl. hold, opacity, width/height,
 * an along-path rider over a cubic DocPath, and a v7 frame-swap layer
 * advancing along the same timeline) rendered frame by frame through BOTH
 * engines (`render --frame k`), decoded and compared — exact 0 delta.
 * The evaluator formulas live in src/timeline.ts ↔ engine-rs/src/timeline.rs;
 * this script proves the whole path (op validation → pose application →
 * flatten) agrees.
 * Run: node scripts/timeline-parity.mjs
 */
import { spawnSync } from 'node:child_process';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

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

function makePhoto(w, h, r, g, b) {
  const cv = createCanvas(w, h);
  const x = cv.getContext('2d');
  for (let yy = 0; yy < h; yy += 2) {
    x.fillStyle = `rgb(${(r + yy * 3) % 256},${(g + yy * 5) % 256},${(b + yy * 7) % 256})`;
    x.fillRect(0, yy, w, 2);
  }
  return cv.toBuffer('image/png');
}

async function decodePixels(pngPath) {
  const img = await loadImage(readFileSync(pngPath));
  const cv = createCanvas(img.width, img.height);
  const ctx = cv.getContext('2d');
  ctx.drawImage(img, 0, 0);
  const d = ctx.getImageData(0, 0, img.width, img.height).data;
  return { w: img.width, h: img.height, data: Buffer.from(d.buffer, d.byteOffset, d.length) };
}

const FRAMES = 5;
const dir = mkdtempSync(join(tmpdir(), 'compo-tl-'));
const fix = mkdtempSync(join(tmpdir(), 'compo-tl-src-'));
let pass = true;
try {
  writeFileSync(join(fix, 'a.png'), makePhoto(80, 60, 200, 40, 30));
  writeFileSync(join(fix, 'b.png'), makePhoto(60, 50, 30, 180, 90));
  writeFileSync(join(fix, 'f0.png'), makePhoto(70, 55, 10, 20, 240));
  writeFileSync(join(fix, 'f1.png'), makePhoto(70, 55, 90, 120, 30));
  writeFileSync(join(fix, 'f2.png'), makePhoto(70, 55, 200, 210, 120));
  tsCli(['new', dir, '--width', '320', '--height', '240']);
  // the swapper's extra frames must exist before setLayerAnimation (the
  // loader checks animation frame files like imageFile)
  mkdirSync(join(dir, 'images'), { recursive: true });
  writeFileSync(join(dir, 'images', 'swapper-1.png'), readFileSync(join(fix, 'f1.png')));
  writeFileSync(join(dir, 'images', 'swapper-2.png'), readFileSync(join(fix, 'f2.png')));
  const batch = [
    { op: 'addLayer', layer: { id: 'mover', kind: 'image' }, imageSource: join(fix, 'a.png') },
    { op: 'addLayer', layer: { id: 'fader', kind: 'image', transform: { x: 220, y: 20 } }, imageSource: join(fix, 'b.png') },
    { op: 'addLayer', layer: { id: 'swapper', kind: 'image', transform: { x: 120, y: 160 } }, imageSource: join(fix, 'f0.png') },
    { op: 'addPath', path: { id: 'orbit', name: 'orbit', subpaths: [{ op: 'combine', points: [
      { x: 40, y: 120 }, { x: 40, y: 40, h2: { x: 160, y: 20 } }, { x: 280, y: 40 }, { x: 280, y: 200, h2: { x: 160, y: 220 } }, { x: 40, y: 200, h2: { x: 40, y: 120 } },
    ] }] } },
    { op: 'setTimeline', timeline: { fps: 10, frameCount: FRAMES, loopCount: 0 } },
    { op: 'setKeyframes', id: 'mover', keyframes: [
      { t: 0, along: 'orbit' },
      { t: 0.5, along: 'orbit', easing: 'easeInOut' },
      { t: 1, along: 'orbit' },
    ] },
    { op: 'setKeyframes', id: 'fader', keyframes: [
      { t: 0, opacity: 1, x: 220, width: 60 },
      { t: 0.25, opacity: 0.2, easing: 'easeIn' },
      { t: 0.75, opacity: 0.9, x: 240, width: 80, easing: 'hold' },
      { t: 1, opacity: 0.5, x: 230, width: 70 },
    ] },
    { op: 'setLayerAnimation', id: 'swapper', animation: {
      frames: [
        { file: 'images/swapper.png', delayMs: 100 },
        { file: 'images/swapper-1.png', delayMs: 100 },
        { file: 'images/swapper-2.png', delayMs: 100 },
      ], loopCount: 0 } },
  ];
  const opsPath = join(fix, 'ops.json');
  writeFileSync(opsPath, JSON.stringify(batch));
  tsCli(['apply', dir, opsPath]);

  for (let k = 0; k < FRAMES; k++) {
    const outTs = join(fix, `ts-${k}.png`);
    const outRs = join(fix, `rs-${k}.png`);
    tsCli(['render', dir, '-o', outTs, '--frame', String(k)]);
    rustCli(['render', dir, '-o', outRs, '--frame', String(k)]);
    const a = await decodePixels(outTs);
    const b = await decodePixels(outRs);
    if (a.w !== b.w || a.h !== b.h) {
      console.error(`  FAIL frame ${k}: dims ${a.w}x${a.h} vs ${b.w}x${b.h}`);
      pass = false;
      continue;
    }
    let max = 0, count = 0, first = -1;
    for (let i = 0; i < a.data.length; i++) {
      const d = Math.abs(a.data[i] - b.data[i]);
      if (d > 0) { count++; if (first < 0) first = i; if (d > max) max = d; }
    }
    if (max === 0) {
      console.log(`  ok  frame ${k}: 0 delta across ${a.data.length / 4} px`);
    } else {
      const px = first / 4;
      console.error(`  FAIL frame ${k}: max delta ${max}/255 on ${count} channels (first @ ${px % a.w},${Math.floor(px / a.w)})`);
      pass = false;
    }
  }
  console.log(pass ? 'timeline parity gate: PASS' : 'timeline parity gate: FAIL');
} finally {
  rmSync(dir, { recursive: true, force: true });
  rmSync(fix, { recursive: true, force: true });
}
process.exit(pass ? 0 : 1);
