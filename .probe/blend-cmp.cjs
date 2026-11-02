/**
 * blend-cmp — the R4.1 blend-kernel gate. Measures the real canvas
 * (@napi-rs/canvas = the TS engine's Skia) for every Canvas2D blend
 * operator and compares against the Rust port (engine-rs/src/blend.rs)
 * through `compo-rs __blend`.
 *
 * Two passes per mode:
 *   1. exhaustive kernel table — 256×256 (s,d) at full alpha (the pure
 *      kernel, no M/alpha chain);
 *   2. randomized records — src/dst RGB × alpha swept, at the given
 *      globalAlpha (exercises the paint-alpha chain + alpha combine).
 *
 * The 8 custom modes have no canvas operator (the TS computes them in JS);
 * those are gated end-to-end by scripts/rust-parity.mjs's blend fixtures.
 *
 * Run: node .probe/blend-cmp.cjs [alpha=1.0]
 */
const { createCanvas } = require('@napi-rs/canvas');
const { spawnSync } = require('node:child_process');
const { writeFileSync, readFileSync, rmSync } = require('node:fs');
const { join } = require('node:path');
const os = require('node:os');

const ALPHA = parseFloat(process.argv[2] || '1.0');
const RS = join(__dirname, '..', 'engine-rs', 'target', 'release', 'compo-rs.exe');
const GCO = [
  'multiply', 'screen', 'overlay', 'darken', 'lighten', 'difference', 'exclusion',
  'hard-light', 'color-dodge', 'color-burn', 'soft-light', 'hue', 'saturation',
  'color', 'luminosity',
];

/** one full-canvas composite pass; returns the read-back RGBA (U of store) */
function drawBatch(gco, srcPx, dstPx, w, h, alpha) {
  const dst = createCanvas(w, h);
  const dx = dst.getContext('2d');
  const di = dx.createImageData(w, h);
  di.data.set(dstPx);
  dx.putImageData(di, 0, 0);
  const src = createCanvas(w, h);
  const sx = src.getContext('2d');
  const si = sx.createImageData(w, h);
  si.data.set(srcPx);
  sx.putImageData(si, 0, 0);
  dx.globalAlpha = alpha;
  dx.globalCompositeOperation = gco;
  dx.drawImage(src, 0, 0);
  return new Uint8ClampedArray(dx.getImageData(0, 0, w, h).data);
}

/** LCG so every run generates identical records */
let seed = 0x12345678;
const rnd = () => {
  seed = (Math.imul(seed, 0x2f9fe705) + 0x9e1c) >>> 0;
  return seed;
};

function runMode(mode) {
  const tmp = join(os.tmpdir(), `blend-cmp-${process.pid}.bin`);
  const tout = join(os.tmpdir(), `blend-cmp-${process.pid}.out`);
  let totalBad = 0;

  // pass 1 — exhaustive (s,d) at sa=da=255, k=1
  {
    const n = 256;
    const srcPx = new Uint8ClampedArray(n * n * 4);
    const dstPx = new Uint8ClampedArray(n * n * 4);
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        const i = (y * n + x) * 4;
        srcPx[i] = y; srcPx[i + 1] = y; srcPx[i + 2] = y; srcPx[i + 3] = 255;
        dstPx[i] = x; dstPx[i + 1] = x; dstPx[i + 2] = x; dstPx[i + 3] = 255;
      }
    }
    const got = drawBatch(mode, srcPx, dstPx, n, n, 1.0);
    // interleaved records: [src rgba][dst rgba] per pixel — the engine's
    // chunks_exact(8) layout
    const rec = new Uint8Array(n * n * 8);
    for (let q = 0; q < n * n; q++) {
        rec.set(srcPx.subarray(q * 4, q * 4 + 4), q * 8);
        rec.set(dstPx.subarray(q * 4, q * 4 + 4), q * 8 + 4);
    }
    writeFileSync(tmp, Buffer.from(rec));
    spawnSync(RS, ['__blend', mode, tmp, tout, '1.0'], { stdio: 'pipe' });
    const want = readFileSync(tout);
    for (let p = 0; p < n * n; p++) {
      for (let c = 0; c < 4; c++) {
        if (got[p * 4 + c] !== want[p * 4 + c]) {
          totalBad++;
          if (totalBad <= 3) {
            console.log(`  kernel table: (s=${Math.floor(p / n)}, d=${p % n}) ch${c} canvas=${got[p * 4 + c]} rust=${want[p * 4 + c]}`);
          }
        }
      }
    }
  }

  // pass 2 — random rgb × alpha × paint alpha
  {
    const n = 262144; // 512×512
    const srcPx = new Uint8ClampedArray(n * 4);
    const dstPx = new Uint8ClampedArray(n * 4);
    for (let p = 0; p < n; p++) {
      const i = p * 4;
      srcPx[i] = rnd() & 255; srcPx[i + 1] = rnd() & 255; srcPx[i + 2] = rnd() & 255; srcPx[i + 3] = rnd() & 255;
      dstPx[i] = rnd() & 255; dstPx[i + 1] = rnd() & 255; dstPx[i + 2] = rnd() & 255; dstPx[i + 3] = rnd() & 255;
    }
    const got = drawBatch(mode, srcPx, dstPx, 512, 512, ALPHA);
    const rec = new Uint8Array(n * 8);
    for (let q = 0; q < n; q++) {
        rec.set(srcPx.subarray(q * 4, q * 4 + 4), q * 8);
        rec.set(dstPx.subarray(q * 4, q * 4 + 4), q * 8 + 4);
    }
    writeFileSync(tmp, Buffer.from(rec));
    spawnSync(RS, ['__blend', mode, tmp, tout, String(ALPHA)], { stdio: 'pipe' });
    const want = readFileSync(tout);
    for (let p = 0; p < n; p++) {
      for (let c = 0; c < 4; c++) {
        if (got[p * 4 + c] !== want[p * 4 + c]) {
          totalBad++;
          if (totalBad <= 3) {
            const i = p * 4;
            console.log(`  random: src=(${srcPx[i]},${srcPx[i + 1]},${srcPx[i + 2]},${srcPx[i + 3]}) dst=(${dstPx[i]},${dstPx[i + 1]},${dstPx[i + 2]},${dstPx[i + 3]}) ch${c} canvas=${got[i + c]} rust=${want[p * 4 + c]}`);
          }
        }
      }
    }
  }

  rmSync(tmp, { force: true });
  rmSync(tout, { force: true });
  return totalBad;
}

let bad = 0;
for (const mode of GCO) {
  const n = runMode(mode);
  bad += n;
  console.log(`${n === 0 ? '  ok  ' : 'FAIL  '}${mode}${ALPHA !== 1 ? ` @${ALPHA}` : ''}: ${n} mismatched channels`);
}
console.log(bad === 0 ? `\nblend gate (alpha=${ALPHA}): PASS` : `\nblend gate (alpha=${ALPHA}): FAIL (${bad})`);
process.exit(bad === 0 ? 0 : 1);
