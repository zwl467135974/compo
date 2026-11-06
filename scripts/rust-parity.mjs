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
      process.stdout.write(JSON.stringify({ w: img.width, h: img.height, data: [...d] }));
    }).catch((e) => { console.error(e); process.exit(1); });
  `;
  const r = spawnSync('node', ['-e', helper, pngPath], { cwd: repo, encoding: 'utf8', maxBuffer: 1 << 28 });
  if (r.status !== 0) throw new Error(`decode failed: ${r.stderr}`);
  return JSON.parse(r.stdout);
}

function compare(name, tsPng, rsPng, expectExact) {
  const a = decodePixels(tsPng);
  const b = decodePixels(rsPng);
  if (a.data.length !== b.data.length) {
    console.error(`FAIL  ${name}: pixel count ${a.data.length} vs ${b.data.length}`);
    return false;
  }
  let max = 0, count = 0, first = -1;
  for (let i = 0; i < a.data.length; i++) {
    const d = Math.abs(a.data[i] - b.data[i]);
    if (d > 0) { count++; if (first < 0) first = i; if (d > max) max = d; }
  }
  if (max === 0) { console.log(`  ok  ${name}: 0 delta across ${a.data.length / 4} px`); return true; }
  const px = first / 4, x = px % a.w, y = Math.floor(px / a.w);
  const tag = expectExact ? 'FAIL' : 'NOTE';
  console.log(`  ${tag}  ${name}: max delta ${max}/255 on ${count} channels (first @ ${x},${y})`);
  return !expectExact;
}

/** Text has no cross-surface bit-parity contract (napi/Skia fillText vs
 *  DirectWrite rasterize their own), so the text gate asserts what must hold
 *  across surfaces: identical canvas dimensions (the mirrored layout math —
 *  per-char wrap, lh, lines×lh+4), the inked pixel count within budget (the
 *  AA engines differ ~10% on small glyphs), exact x geometry (centering,
 *  alignment, wrap), and ink fully inside the canvas on both sides. The
 *  vertical baseline is a measured frontier, not a gate: napi's canvas-'top'
 *  uses Skia/FreeType's hinted ascent (font-dependent 0.72–0.91 em, no font
 *  table predicts it), DWrite uses its own line metrics — a self-consistent
 *  placement, the same class of per-surface difference the editor's DOM
 *  canvas already has against the CLI. */
function compareText(name, tsPng, rsPng, budget = 0.18) {
  const a = decodePixels(tsPng);
  const b = decodePixels(rsPng);
  if (a.w !== b.w || a.h !== b.h) {
    console.error(`FAIL  ${name}: canvas ${a.w}x${a.h} vs ${b.w}x${b.h} (wrap diverged)`);
    return false;
  }
  const ink = (p) => {
    let x0 = p.w, y0 = p.h, x1 = -1, y1 = -1, n = 0;
    for (let y = 0; y < p.h; y++) for (let x = 0; x < p.w; x++) {
      if (p.data[(y * p.w + x) * 4 + 3] > 0) {
        n++;
        if (x < x0) x0 = x; if (x > x1) x1 = x;
        if (y < y0) y0 = y; if (y > y1) y1 = y;
      }
    }
    return { x0, y0, x1, y1, n };
  };
  const ia = ink(a), ib = ink(b);
  if (!ia.n || !ib.n) {
    console.error(`FAIL  ${name}: no ink (ts ${ia.n} px, rs ${ib.n} px)`);
    return false;
  }
  const dc = Math.abs(ia.n - ib.n) / Math.max(ia.n, ib.n);
  const dx = Math.max(Math.abs(ia.x0 - ib.x0), Math.abs(ia.x1 - ib.x1));
  const inside = (q) => q.x0 >= 0 && q.y0 >= 0 && q.x1 < a.w && q.y1 < a.h;
  const overlap = ia.y0 <= ib.y1 && ib.y0 <= ia.y1;
  const ok = dc <= budget && dx <= 3 && inside(ia) && inside(ib) && overlap;
  const dy = Math.abs(ia.y0 - ib.y0);
  console.log(`  ${ok ? 'ok' : 'FAIL'}  ${name}: ink ts=${ia.n} rs=${ib.n} (${(dc * 100).toFixed(1)}%), dx=${dx}px, baseline dy=${dy}px (frontier), canvas ${a.w}x${a.h}`);
  return ok;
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

  // fixture 8 — the adjustment families (R4.2): every manifest adjustment
  // kind over a photo, TS engine as oracle. A few run twice with a gradient
  // mask / partial opacity / a blend mode to gate the strength-mix, blended
  // and neighborhood paths.
  {
    const f8 = join(T, 'adj');
    mkdirSync(join(f8, 'images'), { recursive: true });
    writeFileSync(join(f8, 'images', 'photo.png'), makePhoto(200, 150));
    const mk = createCanvas(200, 150); const mx = mk.getContext('2d');
    const g = mx.createLinearGradient(0, 0, 200, 150);
    g.addColorStop(0, '#000'); g.addColorStop(1, '#fff');
    mx.fillStyle = g; mx.fillRect(0, 0, 200, 150);
    writeFileSync(join(f8, 'images', 'mask.png'), mk.toBuffer('image/png'));
const LENS_BASE = { threshold: 90, flareAmount: 50, flareLength: 60, flareBlue: 80, starAmount: 50, starLength: 12, starPoints: 6, starAngle: 15, mistStrength: 50, mistSize: 30, prismAmount: 80, prismCopies: 5, prismOffset: 6, prismAngle: 180, prismBothWays: false, prismBlur: 0, prismFringe: 30, bokehRadius: 2, bokehBrightness: 50, bokehRing: 100, bokehShape: 'round', volumetricAmount: 60, volumetricDecay: 70, volumetricLength: 45, volumetricX: -1, volumetricY: -1, };
    const ADJ = [
      ['exposure', { exposure: 1.4 }],
      ['exposure+off+gam', { exposure: 0.8, offset: -0.02, gamma: 1.3 }],
      ['levels', { inBlack: 20, inWhite: 230, gamma: 1.4, outBlack: 10, outWhite: 250 }],
      ['curves', { points: [{ x: 0, y: 0 }, { x: 64, y: 90 }, { x: 180, y: 200 }, { x: 255, y: 255 }] }],
      ['curves channels', { points: [{ x: 0, y: 10 }, { x: 255, y: 245 }], channels: { red: [{ x: 0, y: 30 }, { x: 255, y: 220 }], blue: [{ x: 0, y: 0 }, { x: 128, y: 140 }, { x: 255, y: 255 }] } }],
      ['hue-sat', { hue: 40, saturation: 45, lightness: -10 }],
      ['hue-sat colorize', { hue: 150, saturation: 60, lightness: 5, colorize: true }],
      ['threshold', { level: 110 }],
      ['posterize', { levels: 5 }],
      ['channel-mixer mono', { monochrome: true, gray: { red: 60, green: 120, blue: 40, const: 10 } }],
      ['channel-mixer', { red: { red: 100, green: 30, blue: -20, const: 0 }, blue: { red: 20, green: 0, blue: 90, const: 5 } }],
      ['selective abs', { relative: false, ranges: { reds: [0,0,0,0], yellows: [0,0,0,0], greens: [0,0,0,0], cyans: [0,0,0,0], blues: [0,0,0,0], magentas: [0,0,0,0], whites: [0,0,0,0], neutrals: [0,0,0,0], blacks: [0,0,0,0], reds: [30, -10, 20, 0], neutrals: [0, 10, -15, 5] } }],
      ['selective rel', { relative: true, ranges: { reds: [0,0,0,0], yellows: [0,0,0,0], greens: [0,0,0,0], cyans: [0,0,0,0], blues: [0,0,0,0], magentas: [0,0,0,0], whites: [0,0,0,0], neutrals: [0,0,0,0], blacks: [0,0,0,0], blues: [-25, 15, 30, 10], blacks: [10, 0, -20, 0] } }],
      ['photo-filter', { color: [220, 140, 60], density: 55 }],
      ['photo-filter noluma', { color: [60, 140, 220], density: 70, preserveLuminosity: false }],
      ['vibrance', { vibrance: 60, saturation: -20 }],
      ['b-c modern', { brightness: 40, contrast: 25 }],
      ['b-c legacy', { brightness: -30, contrast: -20, legacy: true }],
      ['invert', {}],
      ['gradient-map', { stops: [{ pos: 0, color: [10, 20, 80] }, { pos: 0.5, color: [220, 200, 100] }, { pos: 1, color: [255, 250, 240] }] }],
      ['gradient-map smooth', { stops: [{ pos: 0, color: [10, 20, 80] }, { pos: 0.4, color: [180, 60, 200] }, { pos: 1, color: [250, 240, 100] }], midpoints: [0.3, 0.6], smoothness: 0.7, method: 'smooth' }],
      ['gradient-map perceptual', { stops: [{ pos: 0, color: [0, 0, 0] }, { pos: 0.5, color: [200, 40, 40] }, { pos: 1, color: [255, 255, 255] }], method: 'perceptual', reversed: true }],
      ['black-white', { red: 0.6, green: 1.2, blue: 0.9 }],
      ['black-white 6band', { red: 0.8, green: 1, blue: 0.9, reds: 120, cyans: -60, blues: 40 }],
      ['black-white tint', { red: 1, green: 0.9, blue: 0.7, tintColor: [40, 60, 120] }],
      ['color-balance', { shadow: [-20, 10, 30], mid: [15, -25, 5], highlight: [30, 10, -20] }],
      ['color-balance luma', { shadow: [40, 0, -40], mid: [0, 30, 0], highlight: [-30, -10, 40], preserveLuminosity: true }],
      ['gaussian-blur', { radius: 4 }],
      ['motion-blur', { angle: 30, distance: 9 }],
      ['progressive-blur', { from: 0, to: 6, startX: 40, startY: 20, endX: 180, endY: 120 }],
      ['progressive-blur radial', { from: 1, to: 5, radial: true, inverted: true }],
      ['field-blur two pins', { pins: [{ x: 30, y: 20, blur: 12 }, { x: 150, y: 100, blur: 4 }] }],
      ['field-blur uniform', { pins: [{ x: 90, y: 60, blur: 9 }] }],
      ['tilt-shift', { blur: 14, center: 0.4, band: 0.25, falloff: 0.35 }],
      ['tilt-shift angled', { blur: 10, angle: 30, center: 0.6, band: 0.15, falloff: 0.3 }],
      ['radial-blur spin', { amount: 45, mode: 'spin' }],
      ['radial-blur zoom', { amount: 60, mode: 'zoom', centerX: 120, centerY: 60 }],
      ['halftone circle', { size: 6, shape: 'circle', contrast: 20 }],
      ['halftone line', { size: 5, shape: 'line' }],
      ['halftone dot colors', { size: 7, shape: 'dot', color: [20, 40, 200], background: [250, 240, 220] }],
      ['camera-raw', { exposure: 0.7, contrast: 30, temperature: -25, saturation: 15 }],
      ['camera-raw shadows', { shadows: 45, highlights: -30, whites: 20, blacks: -15 }],
      ['camera-raw mixer+grading', { tint: 20, vibrance: -30, mixer: { hue: [10, 0, -10, 20, 0, 0, -15, 5], saturation: [20, 10, 0, -10, -20, 10, 0, 0], luminance: [0, 15, 0, -10, 0, 20, 0, -5] }, parametric: { shadows: 20, highlights: -15 }, grading: { shadows: { hue: 200, saturation: 40 }, highlights: { hue: 40, saturation: 30, luminance: 10 }, blending: 70, balance: -20 }, calibration: { redHue: 10, blueSaturation: -20 } }],
      ['add-noise', { amount: 25, seed: 7 }],
      ['add-noise mono gauss', { amount: 40, gaussian: true, monochromatic: true, seed: 3 }],
      ['grain', { amount: 60, size: 3, seed: 11 }],
      ['vignette', { amount: 0.6, feather: 0.5 }],
      ['bloom', { size: 6, threshold: 180, intensity: 0.5 }],
      ['dither', { matrix: 'bayer4', strength: 0.5 }],
      ['scanlines', { spacing: 3, thickness: 1, opacity: 0.4 }],
      ['tonal-contrast', { highlight: 30, mid: 20, shadow: -25 }],
      ['rgb-split', { amount: 8, radial: true, blur: 3 }],
      ['sharpen', { amount: 80, radius: 2 }],
      ['denoise', { strength: 70 }],
      ['denoise-nlm', { strength: 60 }],
      ['denoise-nlm max', { strength: 100, preserveDetails: 0, colorNoise: 100 }],
      ['denoise-nlm details', { strength: 80, preserveDetails: 100, colorNoise: 0 }],
      ['lens-correction', { distortion: 30 }],
      ['chromatic-aberration', { amount: 20 }],
      ['defringe', { purpleAmount: 60, purpleHueLow: 270, purpleHueHigh: 330, greenAmount: 30, greenHueLow: 90, greenHueHigh: 150 }],
      ['lens-vignette', { amount: -40, midpoint: 40 }],
      ['calibration', { shadowTint: 30, redHue: 15, redSaturation: -20, greenHue: -10, greenSaturation: 10, blueHue: 20, blueSaturation: 25 }],
      ['lens anamorphic', { ...LENS_BASE, type: 'lens-effects', effect: 'anamorphic', threshold: 92, flareAmount: 60, flareLength: 50, flareBlue: 70 }],
      ['lens starburst', { ...LENS_BASE, type: 'lens-effects', effect: 'starburst', starAmount: 60, starLength: 18, starPoints: 6, starAngle: 20 }],
      ['lens mist', { ...LENS_BASE, type: 'lens-effects', effect: 'mist', mistStrength: 60, mistSize: 40 }],
      ['lens prism', { ...LENS_BASE, type: 'lens-effects', effect: 'prism', prismAmount: 70, prismCopies: 3, prismOffset: 5, prismAngle: 160, prismBlur: 10, prismFringe: 25, prismBothWays: true }],
      ['lens bokeh', { ...LENS_BASE, type: 'lens-effects', effect: 'bokeh', bokehRadius: 2.5, bokehBrightness: 60, bokehRing: 70, bokehShape: 'hexagon' }],
      ['lens volumetric', { ...LENS_BASE, type: 'lens-effects', effect: 'volumetric', volumetricAmount: 70, volumetricDecay: 80, volumetricLength: 50 }],
      ['lens volumetric pinned', { ...LENS_BASE, type: 'lens-effects', effect: 'volumetric', volumetricAmount: 50, volumetricDecay: 60, volumetricLength: 35, volumetricX: 0.25, volumetricY: 0.3 }],
    ];
    const TYPE_OF = {
      'exposure+off+gam': 'exposure', 'curves channels': 'curves', 'hue-sat': 'hue-saturation',
      'hue-sat colorize': 'hue-saturation', 'channel-mixer mono': 'channel-mixer',
      'selective abs': 'selective-color', 'selective rel': 'selective-color',
      'photo-filter noluma': 'photo-filter', 'b-c modern': 'brightness-contrast',
      'b-c legacy': 'brightness-contrast', 'gradient-map smooth': 'gradient-map',
      'gradient-map perceptual': 'gradient-map', 'black-white 6band': 'black-white',
      'black-white tint': 'black-white', 'color-balance luma': 'color-balance',
      'progressive-blur radial': 'progressive-blur',
      'field-blur two pins': 'field-blur', 'field-blur uniform': 'field-blur',
      'tilt-shift angled': 'tilt-shift',
      'radial-blur spin': 'radial-blur', 'radial-blur zoom': 'radial-blur',
      'halftone circle': 'halftone', 'halftone line': 'halftone', 'halftone dot colors': 'halftone', 'camera-raw shadows': 'camera-raw',
      'camera-raw mixer+grading': 'camera-raw', 'add-noise mono gauss': 'add-noise',
      'tonal-contrast': 'tonal-contrast', 'rgb-split': 'rgb-split',
      'lens-correction': 'lens-correction', 'chromatic-aberration': 'chromatic-aberration',
      'lens-vignette': 'lens-vignette', 'calibration': 'calibration',
      'denoise-nlm max': 'denoise-nlm', 'denoise-nlm details': 'denoise-nlm',
      'lens anamorphic': 'lens-effects', 'lens starburst': 'lens-effects',
      'lens mist': 'lens-effects', 'lens prism': 'lens-effects', 'lens bokeh': 'lens-effects', 'lens volumetric': 'lens-effects', 'lens volumetric pinned': 'lens-effects',
    };
    const render = (name, adjustment, extra) => {
      if (!adjustment.type) adjustment.type = TYPE_OF[name] || name;
      const layer = { id: 'a', kind: 'adjustment', adjustment };
      Object.assign(layer, extra || {});
      writeFileSync(join(f8, 'manifest.json'), JSON.stringify({
        format: 'compo-project', version: 3, canvas: { width: 200, height: 150 },
        layers: [
          { id: 'p', kind: 'image', imageFile: 'images/photo.png' },
          layer,
        ],
      }) + '\n');
      tsCli(['render', f8, '-o', join(f8, 'ts.png')]);
      rustCli(['render', f8, '-o', join(f8, 'rs.png')]);
      pass = compare('adj: ' + name, join(f8, 'ts.png'), join(f8, 'rs.png'), true) && pass;
    };
    for (const [name, adjustment] of ADJ) render(name, adjustment);
    render('masked @0.7', { type: 'exposure', exposure: -1 }, { opacity: 0.7, mask: { enabled: true, file: 'images/mask.png' } });
    render('blended multiply', { type: 'curves', points: [{ x: 0, y: 30 }, { x: 255, y: 220 }] }, { blendMode: 'multiply' });
    render('blended screen', { type: 'hue-saturation', hue: 180, saturation: 50, lightness: 0 }, { blendMode: 'screen', opacity: 0.8 });
  }

  // fixture 9 — the render tree (R4.3): groups (pass-through, nested,
  // masked), clipping masks, Fill Opacity and live masks. TS engine oracle.
  {
    const f9 = join(T, 'tree');
    mkdirSync(join(f9, 'images'), { recursive: true });
    writeFileSync(join(f9, 'images', 'base.png'), makePhoto(200, 150));
    writeFileSync(join(f9, 'images', 'top.png'), makePhoto(140, 110));
    // a smaller clip-base shape (partial coverage on purpose)
    const shp = createCanvas(120, 90); const shx = shp.getContext('2d');
    const rg = shx.createRadialGradient(60, 45, 5, 60, 45, 60);
    rg.addColorStop(0, '#ffffff'); rg.addColorStop(1, '#000000');
    shx.fillStyle = rg; shx.fillRect(0, 0, 120, 90);
    writeFileSync(join(f9, 'images', 'shape.png'), shp.toBuffer('image/png'));
    const mk = createCanvas(200, 150); const mx = mk.getContext('2d');
    const lg2 = mx.createLinearGradient(0, 0, 200, 150);
    lg2.addColorStop(0, '#404040'); lg2.addColorStop(1, '#e0e0e0');
    mx.fillStyle = lg2; mx.fillRect(0, 0, 200, 150);
    writeFileSync(join(f9, 'images', 'gmask.png'), mk.toBuffer('image/png'));
    // rotated-clip carries the documented AAA vertex-strip budget (R2.17):
    // the clip base's coverage IS the rotated surface's alpha
    const shot = (name, layers, exact = true) => {
      writeFileSync(join(f9, 'manifest.json'), JSON.stringify({
        format: 'compo-project', version: 3, canvas: { width: 200, height: 150 }, layers,
      }) + '\n');
      tsCli(['render', f9, '-o', join(f9, 'ts.png')]);
      rustCli(['render', f9, '-o', join(f9, 'rs.png')]);
      pass = compare('tree: ' + name, join(f9, 'ts.png'), join(f9, 'rs.png'), exact) && pass;
    };
    shot('group passthrough 100%', [
      { id: 'b', kind: 'image', imageFile: 'images/base.png' },
      { id: 'g', kind: 'image', isGroup: true, opacity: 1 },
      { id: 't1', kind: 'image', imageFile: 'images/top.png', transform: { x: 10, y: 8 }, parentId: 'g' },
      { id: 't2', kind: 'image', imageFile: 'images/top.png', transform: { x: 50, y: 30 }, opacity: 0.6, blendMode: 'multiply', parentId: 'g' },
    ]);
    shot('group @0.5 + blended child', [
      { id: 'b', kind: 'image', imageFile: 'images/base.png' },
      { id: 'g', kind: 'image', isGroup: true, opacity: 0.5 },
      { id: 't1', kind: 'image', imageFile: 'images/top.png', transform: { x: 10, y: 8 }, parentId: 'g' },
      { id: 't2', kind: 'image', imageFile: 'images/top.png', transform: { x: 40, y: 20 }, blendMode: 'screen', parentId: 'g' },
    ]);
    shot('nested groups', [
      { id: 'b', kind: 'image', imageFile: 'images/base.png' },
      { id: 'g1', kind: 'image', isGroup: true, opacity: 0.8 },
      { id: 't1', kind: 'image', imageFile: 'images/top.png', transform: { x: 12, y: 6 }, parentId: 'g1' },
      { id: 'g2', kind: 'image', isGroup: true, opacity: 0.7, parentId: 'g1' },
      { id: 't2', kind: 'image', imageFile: 'images/top.png', transform: { x: 44, y: 32 }, parentId: 'g2' },
      { id: 't3', kind: 'image', imageFile: 'images/shape.png', transform: { x: 60, y: 50 }, opacity: 0.9, parentId: 'g2' },
    ]);
    shot('masked group', [
      { id: 'b', kind: 'image', imageFile: 'images/base.png' },
      { id: 'g', kind: 'image', isGroup: true, opacity: 0.85, mask: { enabled: true, file: 'images/gmask.png' } },
      { id: 't1', kind: 'image', imageFile: 'images/top.png', transform: { x: 10, y: 8 }, parentId: 'g' },
      { id: 't2', kind: 'image', imageFile: 'images/shape.png', transform: { x: 40, y: 30 }, parentId: 'g' },
    ]);
    shot('group + adjustment inside', [
      { id: 'b', kind: 'image', imageFile: 'images/base.png' },
      { id: 'g', kind: 'image', isGroup: true, opacity: 0.6 },
      { id: 't1', kind: 'image', imageFile: 'images/top.png', transform: { x: 10, y: 8 }, parentId: 'g' },
      { id: 'a', kind: 'adjustment', adjustment: { type: 'hue-saturation', hue: -60, saturation: 40, lightness: 10 }, parentId: 'g' },
    ]);
    shot('clip image→shape', [
      { id: 'b', kind: 'image', imageFile: 'images/base.png' },
      { id: 'cbase', kind: 'image', imageFile: 'images/shape.png', transform: { x: 30, y: 20 } },
      { id: 't', kind: 'image', imageFile: 'images/top.png', transform: { x: 10, y: 5 }, opacity: 0.85, clipTo: 'cbase' },
    ]);
    shot('clip chain (two layers → one base)', [
      { id: 'b', kind: 'image', imageFile: 'images/base.png' },
      { id: 'cbase', kind: 'image', imageFile: 'images/shape.png', transform: { x: 20, y: 15 }, opacity: 0.9 },
      { id: 't1', kind: 'image', imageFile: 'images/top.png', transform: { x: 5, y: 0 }, blendMode: 'multiply', clipTo: 'cbase' },
      { id: 't2', kind: 'image', imageFile: 'images/shape.png', transform: { x: 40, y: 40 }, blendMode: 'screen', clipTo: 'cbase' },
    ]);
    shot('clip rotated layer→shape', [
      { id: 'b', kind: 'image', imageFile: 'images/base.png' },
      { id: 'cbase', kind: 'image', imageFile: 'images/shape.png', transform: { x: 30, y: 20, rotation: 21 } },
      { id: 't', kind: 'image', imageFile: 'images/top.png', transform: { x: 10, y: 5 }, clipTo: 'cbase' },
    ], false);
    shot('adjustment clipped to layer', [
      { id: 'cbase', kind: 'image', imageFile: 'images/shape.png', transform: { x: 30, y: 20 } },
      { id: 'a', kind: 'adjustment', adjustment: { type: 'vibrance', vibrance: 70, saturation: 10 }, clipTo: 'cbase' },
    ]);
    shot('fill opacity', [
      { id: 'b', kind: 'image', imageFile: 'images/base.png' },
      { id: 't', kind: 'image', imageFile: 'images/top.png', transform: { x: 20, y: 15 }, fillOpacity: 0.35, opacity: 0.9 },
    ]);
    shot('fill opacity + clip', [
      { id: 'cbase', kind: 'image', imageFile: 'images/shape.png', transform: { x: 30, y: 20 } },
      { id: 't', kind: 'image', imageFile: 'images/top.png', transform: { x: 10, y: 5 }, fillOpacity: 0.5, clipTo: 'cbase' },
    ]);
    const shot4 = (name, layers, exact = true) => {
      writeFileSync(join(f9, 'manifest.json'), JSON.stringify({
        format: 'compo-project', version: 4, canvas: { width: 200, height: 150 }, layers,
      }) + '\n');
      tsCli(['render', f9, '-o', join(f9, 'ts.png')]);
      rustCli(['render', f9, '-o', join(f9, 'rs.png')]);
      pass = compare('tree: ' + name, join(f9, 'ts.png'), join(f9, 'rs.png'), exact) && pass;
    };
    shot4('live mask (maskSourceId)', [
      { id: 'b', kind: 'image', imageFile: 'images/base.png' },
      { id: 'src', kind: 'image', imageFile: 'images/shape.png', transform: { x: 35, y: 25 } },
      { id: 't', kind: 'image', imageFile: 'images/top.png', transform: { x: 10, y: 5 }, maskSourceId: 'src' },
    ]);
    // the rotated source's coverage carries the AAA vertex-strip budget
    shot4('live mask + rotated source', [
      { id: 'b', kind: 'image', imageFile: 'images/base.png' },
      { id: 'src', kind: 'image', imageFile: 'images/shape.png', transform: { x: 35, y: 25, rotation: -18 } },
      { id: 't', kind: 'image', imageFile: 'images/top.png', transform: { x: 10, y: 5 }, blendMode: 'hard-light', maskSourceId: 'src' },
    ], false);
  }

  // fixture 10 — layer effects (R4.4): every effect kind and the bevel
  // matrix (styles × techniques × contours × Range), on plain and rotated
  // layers, plus fill-opacity and clip interactions. TS engine oracle.
  {
    const f10 = join(T, 'fx');
    mkdirSync(join(f10, 'images'), { recursive: true });
    writeFileSync(join(f10, 'images', 'base.png'), makePhoto(200, 150));
    // a shape with soft + hard edges for the effect kernels
    const shp = createCanvas(140, 110); const shx = shp.getContext('2d');
    const rg = shx.createRadialGradient(70, 55, 8, 70, 55, 66);
    rg.addColorStop(0, 'rgba(255,250,240,1)'); rg.addColorStop(0.6, 'rgba(240,180,90,0.95)'); rg.addColorStop(1, 'rgba(240,180,90,0)');
    shx.fillStyle = rg; shx.fillRect(0, 0, 140, 110);
    shx.fillStyle = '#2a6ea0'; shx.fillRect(16, 12, 44, 30);
    shx.fillStyle = '#c03040'; shx.fillRect(70, 60, 50, 36);
    writeFileSync(join(f10, 'images', 'shape.png'), shp.toBuffer('image/png'));
    // a small tile for pattern overlay
    const pat = createCanvas(24, 24); const ptx = pat.getContext('2d');
    for (let y = 0; y < 24; y += 8) for (let x = 0; x < 24; x += 8) {
      ptx.fillStyle = (x + y) % 16 ? '#38706a' : '#d8b058';
      ptx.fillRect(x, y, 8, 8);
    }
    writeFileSync(join(f10, 'images', 'tile.png'), pat.toBuffer('image/png'));
    const shot = (name, effects, extra = {}) => {
      const layer = { id: 't', kind: 'image', imageFile: 'images/shape.png', transform: { x: 24, y: 18, ...(extra.transform || {}) }, effects };
      delete extra.transform;
      Object.assign(layer, extra);
      writeFileSync(join(f10, 'manifest.json'), JSON.stringify({
        format: 'compo-project', version: 2, canvas: { width: 200, height: 150 },
        layers: [
          { id: 'b', kind: 'image', imageFile: 'images/base.png' },
          layer,
        ],
      }) + '\n');
      tsCli(['render', f10, '-o', join(f10, 'ts.png')]);
      rustCli(['render', f10, '-o', join(f10, 'rs.png')]);
      const exact = extra.__budget !== true;
      delete extra.__budget;
      pass = compare('fx: ' + name, join(f10, 'ts.png'), join(f10, 'rs.png'), exact) && pass;
    };
    shot('drop shadow', { shadow: { angle: 120, distance: 9, blur: 7, color: [10, 12, 40], opacity: 0.75 } });
    shot('shadow tight', { shadow: { angle: -35, distance: 3, blur: 2, color: [0, 0, 0], opacity: 1 } });
    shot('outer glow', { outerGlow: { size: 12, color: [120, 255, 190], opacity: 0.8 } });
    shot('outer glow precise+spread', { outerGlow: { size: 10, color: [255, 200, 60], opacity: 0.9, technique: 'precise', spread: 0.4, range: 0.7 } });
    shot('outer glow gradient', { outerGlow: { size: 14, color: [255, 200, 80], opacity: 0.85, range: 0.5, gradient: { stops: [{ pos: 0, color: [255, 240, 180] }, { pos: 0.5, color: [255, 120, 40] }, { pos: 1, color: [180, 20, 60] }] } } });
    shot('outer glow contour', { outerGlow: { size: 12, color: [90, 200, 255], opacity: 0.85, contour: [{ x: 0, y: 0 }, { x: 90, y: 220 }, { x: 190, y: 30 }, { x: 255, y: 255 }] } });
    shot('inner shadow', { innerShadow: { angle: 60, distance: 8, blur: 6, color: [20, 0, 30], opacity: 0.7 } });
    shot('inner glow', { innerGlow: { size: 8, color: [255, 220, 120], opacity: 0.8 } });
    shot('inner glow center', { innerGlow: { size: 10, color: [140, 255, 140], opacity: 0.7, source: 'center', technique: 'precise', range: 0.6 } });
    shot('stroke outside', { stroke: { size: 5, color: [250, 240, 210], opacity: 1, inside: false, position: 'outside' } });
    shot('stroke center', { stroke: { size: 6, color: [40, 200, 240], opacity: 0.95, inside: false, position: 'center' } });
    shot('stroke inside', { stroke: { size: 4, color: [255, 255, 255], opacity: 1, inside: true } });
    shot('color overlay', { colorOverlay: { color: [200, 60, 160], opacity: 0.55 } });
    shot('gradient overlay', { gradientOverlay: { angle: 30, stops: [{ pos: 0, color: [255, 80, 80] }, { pos: 1, color: [40, 40, 200] }], opacity: 0.85 } });
    shot('pattern overlay', { patternOverlay: { patternFile: 'images/tile.png', scale: 75, opacity: 0.8 } });
    shot('pattern overlay multiply', { patternOverlay: { patternFile: 'images/tile.png', scale: 120, opacity: 0.9, blend: 'multiply' } });
    shot('satin', { satin: { color: [255, 240, 240], opacity: 0.7, angle: 19, distance: 12, blur: 8 } });
    shot('satin invert+contour', { satin: { color: [200, 255, 220], opacity: 0.75, angle: -60, distance: 16, blur: 10, contour: [{ x: 0, y: 255 }, { x: 128, y: 30 }, { x: 255, y: 255 }], invert: true } });
    const bevel = (o) => ({ style: 'inner', size: 8, depth: 120, angle: 120, altitude: 30, highlightColor: [255, 255, 240], shadowColor: [30, 20, 10], opacity: 0.75, ...o });
    shot('bevel inner smooth', { bevelEmboss: bevel({}) });
    shot('bevel outer smooth', { bevelEmboss: bevel({ style: 'outer' }) });
    shot('bevel emboss smooth', { bevelEmboss: bevel({ style: 'emboss', size: 12 }) });
    shot('bevel pillow smooth', { bevelEmboss: bevel({ style: 'pillow', size: 10 }) });
    shot('bevel chisel hard', { bevelEmboss: bevel({ technique: 'chiselHard' }) });
    shot('bevel chisel soft', { bevelEmboss: bevel({ technique: 'chiselSoft', size: 14 }) });
    shot('bevel emboss chisel', { bevelEmboss: bevel({ style: 'emboss', technique: 'chiselHard', size: 12 }) });
    shot('bevel down', { bevelEmboss: bevel({ direction: 'down' }) });
    shot('bevel contour+range', { bevelEmboss: bevel({ size: 14, contour: [{ x: 0, y: 0 }, { x: 128, y: 255 }, { x: 255, y: 0 }], contourRange: 0.7 }) });
    shot('bevel gloss contour', { bevelEmboss: bevel({ glossContour: [{ x: 0, y: 0 }, { x: 128, y: 210 }, { x: 255, y: 255 }] }) });
    shot('bevel custom modes', { bevelEmboss: bevel({ highlightBlend: 'overlay', shadowBlend: 'color', highlightOpacity: 0.9, shadowOpacity: 0.6, altitude: 55 }) });
    shot('bevel soften', { bevelEmboss: bevel({ soften: 3, size: 10 }) });
    shot('stroke emboss', { stroke: { size: 6, color: [255, 250, 240], opacity: 1, inside: false, position: 'outside' }, bevelEmboss: bevel({ style: 'stroke', size: 8 }) });
    shot('stack: overlay+shadow+glow+bevel', {
      colorOverlay: { color: [240, 200, 120], opacity: 0.4 },
      shadow: { angle: 135, distance: 7, blur: 6, color: [0, 10, 20], opacity: 0.7 },
      outerGlow: { size: 9, color: [255, 170, 60], opacity: 0.6 },
      bevelEmboss: bevel({ style: 'emboss', size: 7 }),
    });
    shot('fill opacity keeps effects', { shadow: { angle: 90, distance: 8, blur: 5, color: [10, 10, 30], opacity: 0.8 } }, { fillOpacity: 0.0 });
    shot('effects + clip', { shadow: { angle: 90, distance: 6, blur: 5, color: [0, 0, 0], opacity: 0.8 } }, { clipTo: 'b' });
    shot('effects on rotated layer', { shadow: { angle: 120, distance: 8, blur: 6, color: [0, 0, 0], opacity: 0.75 }, bevelEmboss: bevel({ size: 6 }) }, { transform: { x: 30, y: 20, rotation: 18 }, __budget: true });
    // effects inside a group at partial opacity (the group's opacity
    // multiplies the under-planes' paint alpha too)
    {
      writeFileSync(join(f10, 'manifest.json'), JSON.stringify({
        format: 'compo-project', version: 2, canvas: { width: 200, height: 150 },
        layers: [
          { id: 'b', kind: 'image', imageFile: 'images/base.png' },
          { id: 'g', kind: 'image', isGroup: true, opacity: 0.6 },
          { id: 't', kind: 'image', imageFile: 'images/shape.png', transform: { x: 24, y: 18 }, parentId: 'g',
            effects: { shadow: { angle: 90, distance: 6, blur: 5, color: [0, 0, 0], opacity: 0.8 }, outerGlow: { size: 8, color: [255, 200, 100], opacity: 0.7 } } },
        ],
      }) + '\n');
      tsCli(['render', f10, '-o', join(f10, 'ts.png')]);
      rustCli(['render', f10, '-o', join(f10, 'rs.png')]);
      pass = compare('fx: effects in group @0.6', join(f10, 'ts.png'), join(f10, 'rs.png'), true) && pass;
    }
  }

  // fixture 11 — text rasterization (R4.5): apply materializes a text
  // layer's pixels — TS through src/text-raster.ts (napi/Skia fillText),
  // Rust through engine-rs text.rs (DirectWrite glyph runs). Text has no
  // cross-surface bit-parity contract, so the gate is structural
  // (compareText): same canvas, same ink footprint.
  {
    const f11 = join(T, 'text');
    const blank = JSON.stringify({ format: 'compo-project', version: 3, canvas: { width: 800, height: 600 }, layers: [] }) + '\n';
    const cases = [
      ['cjk headline', { content: '静界·主动降噪', font: '"Microsoft YaHei"', size: 66, color: [20, 20, 20], align: 'center', boxW: 720, bold: true }],
      ['latin wrap', { content: 'Hello compo world, a longish latin line that wraps', font: 'Arial', size: 32, color: [10, 10, 10], align: 'left', boxW: 300 }],
      ['mixed lines', { content: '标题 Title 123\n第二段 mixed 中英 line', font: '"Microsoft YaHei"', size: 28, color: [200, 40, 40], align: 'left', boxW: 400 }],
      ['right aligned', { content: 'signed off', font: 'Georgia', size: 24, color: [0, 0, 0], align: 'right', boxW: 260 }],
      ['italic small', { content: 'The quick brown fox', font: 'Arial', size: 18, color: [30, 60, 90], align: 'left', italic: true }],
    ];
    for (const [name, text] of cases) {
      for (const eng of ['ts', 'rs']) {
        const dir = join(f11, eng);
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, 'manifest.json'), blank);
        writeFileSync(join(dir, 'ops.json'), JSON.stringify([{ op: 'addLayer', layer: { id: 'tx', kind: 'image', transform: { x: 40, y: 44 }, text } }]));
        (eng === 'ts' ? tsCli : rustCli)(['apply', dir, join(dir, 'ops.json')]);
      }
      pass = compareText('text: ' + name, join(f11, 'ts', 'images', 'tx.png'), join(f11, 'rs', 'images', 'tx.png')) && pass;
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
