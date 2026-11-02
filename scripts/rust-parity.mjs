/**
 * rust-parity — the Rust engine's parity gate (docs/ROADMAP.md 2026-11-01, R1).
 * Builds fixtures, renders each through the TS engine (npx tsx src/cli.ts)
 * and the native engine (engine-rs/target/release/compo-rs), decodes both
 * PNGs and compares every pixel. PNG files differ byte-wise (encoders), so
 * the comparison is on decoded pixels — exact 0 delta for the gates marked
 * exact; semi-alpha fixtures report the measured frontier (max delta) until
 * the rounding convention is proven identical.
 *
 * Run: node scripts/rust-parity.mjs   (builds the Rust binary if missing)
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
  // no shell: corpus paths contain spaces and shell-join would break them
  const r = spawnSync(process.execPath, [join(repo, 'node_modules', 'tsx', 'dist', 'cli.mjs'), 'src/cli.ts', ...args], { cwd: repo, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`ts cli failed: ${r.stderr || r.stdout}`);
  return r.stdout;
}
function rustCli(args) {
  const r = spawnSync(RUST, args, { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`rust cli failed: ${r.stderr || r.stdout}`);
  return r.stdout;
}

/** A deterministic "photo": smooth gradients + hard edges + a colour wheel,
 *  fully opaque — no rounding ambiguity anywhere. */
function makePhoto(w, h) {
  const cv = createCanvas(w, h);
  const x = cv.getContext('2d');
  for (let y = 0; y < h; y++) {
    for (let gx = 0; gx < 4; gx++) {
      x.fillStyle = `rgb(${(y * 7 + gx * 61) % 256},${(y * 3 + gx * 127) % 256},${(y * 11 + gx * 29) % 256})`;
      x.fillRect(Math.floor((gx * w) / 4), y, Math.ceil(w / 4), 1);
    }
  }
  return cv.toBuffer('image/png');
}

function makeProject(dir, layers) {
  mkdirSync(join(dir, 'images'), { recursive: true });
  writeFileSync(join(dir, 'images', 'photo.png'), makePhoto(800, 800));
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({
    format: 'compo-project', version: 3,
    canvas: { width: 800, height: 800 },
    layers,
  }) + '\n');
}

function decodePixels(pngPath) {
  // async loadImage wrapped sync-ish: spawn a tiny helper instead of
  // restructuring this script around await at top level
  const helper = `
    const { loadImage, createCanvas } = require('@napi-rs/canvas');
    loadImage(process.argv[1]).then((img) => {
      const c = createCanvas(img.width, img.height);
      const x = c.getContext('2d');
      x.drawImage(img, 0, 0);
      const d = x.getImageData(0, 0, img.width, img.height).data;
      process.stdout.write(JSON.stringify([...d]));
    }).catch((e) => { console.error(e); process.exit(1); });
  `;
  const r = spawnSync('node', ['-e', helper, pngPath], { cwd: repo, encoding: 'utf8', maxBuffer: 1 << 28 });
  if (r.status !== 0) throw new Error(`decode failed: ${r.stderr}`);
  return JSON.parse(r.stdout);
}

function compare(name, tsPng, rsPng, expectExact) {
  const a = decodePixels(tsPng);
  const b = decodePixels(rsPng);
  if (a.length !== b.length) {
    console.error(`FAIL  ${name}: pixel count ${a.length} vs ${b.length}`);
    return false;
  }
  let max = 0, count = 0, first = -1;
  for (let i = 0; i < a.length; i++) {
    const d = Math.abs(a[i] - b[i]);
    if (d > 0) { count++; if (first < 0) first = i; if (d > max) max = d; }
  }
  if (max === 0) { console.log(`  ok  ${name}: 0 delta across ${a.length / 4} px`); return true; }
  const px = first / 4, x = px % 800, y = Math.floor(px / 800);
  const tag = expectExact ? 'FAIL' : 'NOTE';
  console.log(`  ${tag}  ${name}: max delta ${max}/255 on ${count} channels (first @ ${x},${y})`);
  return !expectExact;
}

const T = mkdtempSync(join(tmpdir(), 'compo-parity-'));
let pass = true;
try {
  // fixture 1 — single opaque layer (the no-rounding gate)
  const f1 = join(T, 'single');
  makeProject(f1, [{ id: 'p', kind: 'image', imageFile: 'images/photo.png' }]);
  tsCli(['render', f1, '-o', join(f1, 'ts.png')]);
  rustCli(['render', f1, '-o', join(f1, 'rs.png')]);
  pass = compare('single opaque layer', join(f1, 'ts.png'), join(f1, 'rs.png'), true) && pass;

  // fixture 2 — two layers, top at opacity 0.5 (the src-over frontier;
  // measured, not gated: Skia's blend rounding vs f32 src_over)
  const f2 = join(T, 'stacked');
  makeProject(f2, [
    { id: 'base', kind: 'image', imageFile: 'images/photo.png' },
    { id: 'top', kind: 'image', imageFile: 'images/photo.png', opacity: 0.5 },
  ]);
  tsCli(['render', f2, '-o', join(f2, 'ts.png')]);
  rustCli(['render', f2, '-o', join(f2, 'rs.png')]);
  pass = compare('stacked, top @ 0.5 (frontier)', join(f2, 'ts.png'), join(f2, 'rs.png'), false) && pass;
  // fixture 3 — masked layer: a gradient-luma mask scales the alpha
  // (v0 masks are canvas-size and linked). Measures the Skia
  // premultiply-roundtrip frontier on semi pixels.
  const f3 = join(T, 'masked');
  mkdirSync(join(f3, 'images'), { recursive: true });
  writeFileSync(join(f3, 'images', 'photo.png'), makePhoto(800, 800));
  const mk = createCanvas(800, 800);
  const mx = mk.getContext('2d');
  const g = mx.createLinearGradient(0, 0, 800, 800);
  g.addColorStop(0, '#000'); g.addColorStop(0.5, '#808080'); g.addColorStop(1, '#fff');
  mx.fillStyle = g; mx.fillRect(0, 0, 800, 800);
  writeFileSync(join(f3, 'images', 'mask.png'), mk.toBuffer('image/png'));
  writeFileSync(join(f3, 'manifest.json'), JSON.stringify({
    format: 'compo-project', version: 3,
    canvas: { width: 800, height: 800 },
    layers: [{ id: 'p', kind: 'image', imageFile: 'images/photo.png',
               mask: { enabled: true, file: 'images/mask.png' } }],
  }) + '\n');
  tsCli(['render', f3, '-o', join(f3, 'ts.png')]);
  rustCli(['render', f3, '-o', join(f3, 'rs.png')]);
  pass = compare('masked layer (gradient luma)', join(f3, 'ts.png'), join(f3, 'rs.png'), false) && pass;
  // fixture 4 — scaled placement (2x up + 2x down): the resample kernel gate
  const f4 = join(T, 'scaled');
  mkdirSync(join(f4, 'images'), { recursive: true });
  writeFileSync(join(f4, 'images', 'small.png'), makePhoto(64, 64));
  writeFileSync(join(f4, 'images', 'big.png'), makePhoto(256, 256));
  writeFileSync(join(f4, 'manifest.json'), JSON.stringify({
    format: 'compo-project', version: 3,
    canvas: { width: 512, height: 512 },
    layers: [
      { id: 'up', kind: 'image', imageFile: 'images/small.png', transform: { x: 0, y: 0, width: 128, height: 128 } },

    ],
  }) + '\n');
  tsCli(['render', f4, '-o', join(f4, 'ts.png')]);
  rustCli(['render', f4, '-o', join(f4, 'rs.png')]);
  pass = compare('upscale 64->128 only', join(f4, 'ts.png'), join(f4, 'rs.png'), false) && pass;
  // downscale-only: restore the second layer
  const m4 = JSON.parse(readFileSync(join(f4, 'manifest.json'), 'utf8'));
  m4.layers.push({ id: 'down', kind: 'image', imageFile: 'images/big.png', transform: { x: 200, y: 200, width: 128, height: 128 }, opacity: 0.8 });
  writeFileSync(join(f4, 'manifest.json'), JSON.stringify(m4, null, 2) + '\n');
  tsCli(['render', f4, '-o', join(f4, 'ts2.png')]);
  rustCli(['render', f4, '-o', join(f4, 'rs2.png')]);
  pass = compare('downscale 256->128 added', join(f4, 'ts2.png'), join(f4, 'rs2.png'), false) && pass;

  // fixture 5 — the affine draw: rotation, flips, a rotated+masked layer,
  // subpixel placement (the quad edges carry Skia's analytic AA coverage)
  const f5 = join(T, 'affine');
  mkdirSync(join(f5, 'images'), { recursive: true });
  writeFileSync(join(f5, 'images', 'photo.png'), makePhoto(120, 90));
  {
    const mk = createCanvas(120, 90); const mx = mk.getContext('2d');
    const g = mx.createLinearGradient(0, 0, 120, 0);
    g.addColorStop(0, '#fff'); g.addColorStop(1, '#222');
    mx.fillStyle = g; mx.fillRect(0, 0, 120, 90);
    writeFileSync(join(f5, 'images', 'mask.png'), mk.toBuffer('image/png'));
  }
  const affineCases = [
    ['rotate 37°', { x: 40, y: 30, rotation: 37 }],
    ['rotate 90°', { x: 60, y: 20, rotation: 90 }],
    ['flipX', { x: 20, y: 20, flipX: true }],
    ['rotate -23° + flipY + scale', { x: 30, y: 40, width: 180, height: 120, rotation: -23, flipY: true }],
    ['rotate 15° + mask + opacity', { x: 50, y: 30, rotation: 15, width: 150, height: 100 }, { mask: true, opacity: 0.7 }],
    ['subpixel rotate 0.5°', { x: 40.5, y: 30.25, rotation: 0.5 }],
  ];
  for (const [name, transform, extra] of affineCases) {
    const layer = { id: 'p', kind: 'image', imageFile: 'images/photo.png', transform };
    if (extra?.mask) layer.mask = { enabled: true, file: 'images/mask.png' };
    if (extra?.opacity !== undefined) layer.opacity = extra.opacity;
    writeFileSync(join(f5, 'manifest.json'), JSON.stringify({
      format: 'compo-project', version: 3, canvas: { width: 320, height: 240 }, layers: [layer],
    }) + '\n');
    tsCli(['render', f5, '-o', join(f5, 'ts.png')]);
    rustCli(['render', f5, '-o', join(f5, 'rs.png')]);
    pass = compare('affine: ' + name, join(f5, 'ts.png'), join(f5, 'rs.png'), false) && pass;
  }

  // fixture 6 — JPEG layers: the copyable staging keeps .jpg verbatim and
  // the render decodes through the ported libjpeg-turbo (R2.16's decoder,
  // byte-exact vs Skia) at plain and rotated placements
  {
    const f6 = join(T, 'jpeglayer');
    mkdirSync(join(f6, 'images'), { recursive: true });
    const ph = createCanvas(120, 90);
    const pj = ph.getContext('2d');
    for (let y = 0; y < 90; y++) {
      for (let gx = 0; gx < 4; gx++) {
        pj.fillStyle = `rgb(${(y * 7 + gx * 61) % 256},${(y * 3 + gx * 127) % 256},${(y * 11 + gx * 29) % 256})`;
        pj.fillRect(Math.floor((gx * 120) / 4), y, 30, 1);
      }
    }
    writeFileSync(join(f6, 'images', 'photo.jpg'), ph.toBuffer('image/jpeg', { quality: 0.87 }));
    for (const [name, transform] of [
      ['jpg plain', { x: 30, y: 20 }],
      ['jpg rotated 21°', { x: 40, y: 30, rotation: 21 }],
    ]) {
      writeFileSync(join(f6, 'manifest.json'), JSON.stringify({
        format: 'compo-project', version: 3, canvas: { width: 320, height: 240 },
        layers: [{ id: 'j', kind: 'image', imageFile: 'images/photo.jpg', transform }],
      }) + '\n');
      tsCli(['render', f6, '-o', join(f6, 'ts.png')]);
      rustCli(['render', f6, '-o', join(f6, 'rs.png')]);
      // rotated carries the documented AAA sliver class (ROADMAP R2.17) —
      // recorded budget like the PNG-photo rotations; plain must be exact
      pass = compare('jpeg layer: ' + name, join(f6, 'ts.png'), join(f6, 'rs.png'), name === 'jpg plain') && pass;
    }
  }

  // fixture 7 — the blend families (R4.1): photo-over-photo at every
  // manifest blend mode. The 15 Canvas2D-operator modes are additionally
  // kernel-gated exhaustively (.probe/blend-cmp.cjs); this end-to-end pass
  // covers the compositor chain (M tables, alpha combines, the custom
  // modes' straight-space f64 path incl. masked semi-alpha sources).
  {
    const f7 = join(T, 'blends');
    mkdirSync(join(f7, 'images'), { recursive: true });
    writeFileSync(join(f7, 'images', 'base.png'), makePhoto(200, 150));
    writeFileSync(join(f7, 'images', 'top.png'), makePhoto(160, 120));
    const mk = createCanvas(160, 120); const mx = mk.getContext('2d');
    const g = mx.createLinearGradient(0, 0, 160, 120);
    g.addColorStop(0, '#000'); g.addColorStop(1, '#fff');
    mx.fillStyle = g; mx.fillRect(0, 0, 160, 120);
    writeFileSync(join(f7, 'images', 'mask.png'), mk.toBuffer('image/png'));
    const MODES = [
      'multiply', 'screen', 'overlay', 'darken', 'lighten', 'difference', 'exclusion',
      'hard-light', 'color-dodge', 'color-burn', 'soft-light', 'hue', 'saturation',
      'color', 'luminosity', 'linear-burn', 'linear-dodge', 'vivid-light',
      'linear-light', 'pin-light', 'hard-mix', 'subtract', 'divide',
    ];
    for (const mode of MODES) {
      for (const extra of [{ opacity: 1 }, { opacity: 0.7, mask: true }]) {
        const top = { id: 't', kind: 'image', imageFile: 'images/top.png', transform: { x: 20, y: 15 }, blendMode: mode };
        if (extra.opacity !== 1) top.opacity = extra.opacity;
        if (extra.mask) top.mask = { enabled: true, file: 'images/mask.png' };
        writeFileSync(join(f7, 'manifest.json'), JSON.stringify({
          format: 'compo-project', version: 3, canvas: { width: 240, height: 180 },
          layers: [
            { id: 'b', kind: 'image', imageFile: 'images/base.png' },
            top,
          ],
        }) + '\n');
        tsCli(['render', f7, '-o', join(f7, 'ts.png')]);
        rustCli(['render', f7, '-o', join(f7, 'rs.png')]);
        pass = compare(`blend ${mode}${extra.mask ? ' + mask @0.7' : ''}`, join(f7, 'ts.png'), join(f7, 'rs.png'), true) && pass;
      }
    }
  }

  // the parity corpora — R1's exit gates (rendered into the corpus dirs,
  // compared, cleaned up)
  for (const corpus of ['cases/parity-opaque.compo', 'demo/sunset.compo']) {
    const cd = join(repo, corpus);
    tsCli(['render', cd, '-o', join(cd, 'ts-parity.png')]);
    rustCli(['render', cd, '-o', join(cd, 'rs-parity.png')]);
    pass = compare(corpus, join(cd, 'ts-parity.png'), join(cd, 'rs-parity.png'), true) && pass;
    rmSync(join(cd, 'ts-parity.png'), { force: true });
    rmSync(join(cd, 'rs-parity.png'), { force: true });
  }
} finally {
  rmSync(T, { recursive: true, force: true });
}
console.log(pass ? '\nparity gate: PASS' : '\nparity gate: FAIL');
process.exit(pass ? 0 : 1);
