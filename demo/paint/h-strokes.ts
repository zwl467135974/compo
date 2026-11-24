// Colour rebuild, stage H — the STROKES.
// Stage C gives every region its measured tone; this stage is what makes it a
// painting: the tones are laid down as brush strokes whose colours come from
// the SAME measured palette (the tone curve's levels — a stroke takes the
// colour of the level nearest its own luma, so the whole picture is painted
// in a handful of measured colours), and whose directions are MEASURED:
//   hair   along the hair's flow — the structure tensor of the photo's luma,
//          averaged over a wide neighbourhood (a raw per-pixel orientation
//          is noise outside the lit waves: the first attempt marble'd)
//   skin   dabs elongated along the isophotes of the smoothed shading field
//          (they follow the form), round where the form is flat
//   cloth  long strokes along the fabric's own structure
// A seeded PRNG jitters the seeds, sizes and colours: same seed, same
// strokes. No photo pixel is copied — a stroke is a path, a width and a
// palette colour.
// Usage: npx tsx demo/paint/h-strokes.ts [seed=7]
import { loadRgba, labelsAtDoc, CLS, DOC_W, DOC_H, ROOT, luma, erode, gaussFloat, dilate, tensorFlow, directionField, type Flow, writeFileSync } from './lib.js';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { applyOps, type Op } from '../../src/ops.js';
import { loadProject } from '../../src/loader.js';
import { renderProjectPng } from '../../src/render.js';
import { readFileSync } from 'node:fs';

const N = DOC_W * DOC_H, W = DOC_W, H = DOC_H;
const SEED = Number(process.argv[2] ?? 7);
const params = JSON.parse(readFileSync('demo/genesis-face/paint-params.json', 'utf8')) as Record<string, { levels: number[]; curve: number[][] }>;
const photo = await loadRgba(ROOT + '/images/photo-base.png');
const labels = await labelsAtDoc();
const clamp = (v: number, a: number, b: number): number => (v < a ? a : v > b ? b : v);
const grayOf = async (file: string, scale = 1): Promise<Float32Array> => {
  const m = await loadRgba(ROOT + '/images/' + file);
  const v = new Float32Array(N);
  for (let i = 0; i < N; i++) v[i] = (m.d[i * 4] / 255) * scale;
  return v;
};
const binOf = (m: Float32Array): Float32Array => { const b = new Float32Array(N); for (let i = 0; i < N; i++) b[i] = m[i] >= 0.5 ? 1 : 0; return b; };
const at = (f: Float32Array, x: number, y: number): number => f[Math.max(0, Math.min(H - 1, Math.round(y))) * W + Math.max(0, Math.min(W - 1, Math.round(x)))];

/** the palette colour nearest to a luma (the tone curve's own levels) */
const paletteFor = (key: string): ((Lv: number) => [number, number, number]) => {
  const { levels, curve } = params[key];
  return (Lv: number): [number, number, number] => {
    let k = 0;
    for (let j = 1; j < levels.length; j++) if (Math.abs(Lv - levels[j]) < Math.abs(Lv - levels[k])) k = j;
    return [curve[k][0], curve[k][1], curve[k][2]];
  };
};
/** the index of the level nearest to a luma */
const nearestLevel = (key: string): ((Lv: number) => number) => {
  const { levels } = params[key];
  return (Lv: number): number => {
    let k = 0;
    for (let j = 1; j < levels.length; j++) if (Math.abs(Lv - levels[j]) < Math.abs(Lv - levels[k])) k = j;
    return k;
  };
};
/** the tone curve itself, interpolated (the smooth colour at a luma) */
const curveAt = (key: string): ((Lv: number) => [number, number, number]) => {
  const { levels, curve } = params[key];
  return (Lv: number): [number, number, number] => {
    if (Lv <= levels[0]) return [curve[0][0], curve[0][1], curve[0][2]];
    for (let j = 1; j < levels.length; j++) {
      if (Lv <= levels[j]) {
        const t = (Lv - levels[j - 1]) / (levels[j] - levels[j - 1]);
        return [0, 1, 2].map((c) => curve[j - 1][c] + (curve[j][c] - curve[j - 1][c]) * t) as [number, number, number];
      }
    }
    const last = curve[curve.length - 1];
    return [last[0], last[1], last[2]];
  };
};
/** mulberry32 — the one source of randomness in the painting */
const rng = (seed: number): (() => number) => {
  let a = seed | 0;
  return (): number => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};
const rnd = rng(SEED);
const use = {
  counts: {} as Record<string, number>,
};

// ------------------------------------------------- the orientation fields ----
const Lph = new Float32Array(N);
for (let i = 0; i < N; i++) Lph[i] = luma(photo.d[i * 4], photo.d[i * 4 + 1], photo.d[i * 4 + 2]);
/** the isophotes of a smoothed field (the structure runs ACROSS its gradient) */
const isophotesOf = (field: Float32Array, sigma: number): Flow => {
  const F = gaussFloat(field, W, H, 3);
  const gx = new Float32Array(N), gy = new Float32Array(N);
  for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
    const i = y * W + x;
    gx[i] = (F[i + 1] - F[i - 1]) * 0.5; gy[i] = (F[i + W] - F[i - W]) * 0.5;
  }
  const d = directionField(new Float32Array(N).map((_, i) => gx[i] * gx[i] - gy[i] * gy[i]), new Float32Array(N).map((_, i) => -2 * gx[i] * gy[i]), W, H, sigma);
  // how strongly the form turns here (luma per px): drives the dab's elongation
  d.strength = gaussFloat(new Float32Array(N).map((_, i) => Math.hypot(gx[i], gy[i])), W, H, sigma);
  return d;
};

// ------------------------------------------------------------ the strokes ----
const push = async (spec: { id: string; name: string; above: string; clipTo: string; opacity: number }, canvas: import('@napi-rs/canvas').Canvas): Promise<void> => {
  const file = `demo/genesis-face/${spec.id}.png`;
  writeFileSync(file, canvas.toBuffer('image/png'));
  const ops: Op[] = [{ op: 'importImage', as: spec.id, source: file }];
  if (loadProject(ROOT).manifest.layers.some((l) => l.id === spec.id)) ops.push({ op: 'updateLayer', id: spec.id, patch: { name: spec.name, visible: true, opacity: spec.opacity, clipTo: spec.clipTo } });
  else ops.push({ op: 'addLayer', above: spec.above, layer: { id: spec.id, kind: 'image', name: spec.name, visible: true, opacity: spec.opacity, imageFile: `images/${spec.id}.png`, clipTo: spec.clipTo } });
  await applyOps(ROOT, ops);
};
/** follow a flow from a seed both ways; returns the polyline */
const follow = (x: number, y: number, flow: Flow, inside: (x: number, y: number) => boolean, steps: number, stepLen: number, minRel: number): Array<[number, number]> => {
  const dirAt = (px: number, py: number): [number, number] => {
    const i = Math.round(py) * W + Math.round(px);
    const psi = 0.5 * Math.atan2(flow.sy[i], flow.cx[i]);
    return [Math.cos(psi), Math.sin(psi)];
  };
  const half = (sgn: number): Array<[number, number]> => {
    let px = x, py = y;
    let [dx, dy] = dirAt(px, py);
    dx *= sgn; dy *= sgn;
    const out: Array<[number, number]> = [];
    for (let k = 0; k < steps; k++) {
      const [ux, uy] = dirAt(px, py);
      const keep = dx * ux + dy * uy >= 0; // the eigenvector's sign is arbitrary: keep going our way
      const nx = keep ? ux : -ux, ny = keep ? uy : -uy;
      dx = dx * 0.55 + nx * 0.45; dy = dy * 0.55 + ny * 0.45;
      const m = Math.hypot(dx, dy) || 1;
      px += (dx / m) * stepLen; py += (dy / m) * stepLen;
      if (!inside(px, py) || at(flow.rel, px, py) < minRel) break;
      out.push([px, py]);
    }
    return out;
  };
  const a = half(1), b = half(-1).reverse();
  return [...b, [x, y], ...a];
};
const jitter = (base: [number, number, number], amp: number): string => {
  const t = (rnd() - 0.5) * amp;
  return `rgb(${Math.round(clamp(base[0] + t, 0, 255))},${Math.round(clamp(base[1] + t * 0.7, 0, 255))},${Math.round(clamp(base[2] + t * 0.6, 0, 255))})`;
};
/** seeds on a jittered, half-offset grid inside a region */
function* seeds(inside: Float32Array, S: number): Generator<[number, number]> {
  for (let y0 = 2; y0 < H - 2; y0 += S) {
    const row = Math.round(y0 / S);
    for (let x0 = 2; x0 < W - 2; x0 += S) {
      const x = x0 + (row % 2 ? S * 0.5 : 0) + (rnd() - 0.5) * S * 0.9, y = y0 + (rnd() - 0.5) * S * 0.9;
      if (at(inside, x, y) > 0.5) yield [x, y];
    }
  }
}

// --- HAIR: strand strokes along the flow --------------------------------------
{
  const region = binOf(await grayOf('hair.region.png'));
  const field = await grayOf('hair.field.png', 255);
  const inside = erode(region, W, H, 2);
  const levelOf = nearestLevel('hair');
  // the hair's flow: the structure tensor of the HAIR's own luma, averaged
  // over ~10px — the hair's flow, not its strand noise. Everything outside
  // the region is flat: the photo's white cut edge is a strong horizontal
  // step, and within ~30px of it the tensor made every stroke a horizontal
  // band (a pile of them stacked along the bottom of the hair)
  let hairSum = 0, hairN = 0;
  for (let i = 0; i < N; i++) if (region[i] > 0.5) { hairSum += Lph[i]; hairN++; }
  const hairMean = hairSum / Math.max(1, hairN);
  const flow = tensorFlow(new Float32Array(N).map((_, i) => (region[i] > 0.5 ? Lph[i] : hairMean)), W, H, 3.2, 10);
  const cv = createCanvas(W, H), g = cv.getContext('2d');
  g.lineCap = 'round'; g.lineJoin = 'round';
  const inHair = (x: number, y: number): boolean => x >= 1 && y >= 1 && x < W - 1 && y < H - 1 && at(inside, x, y) > 0.5;
  let n = 0;
  for (const [x, y] of seeds(inside, 3.6)) {
    const Lv = at(field, x, y);
    const lit = Lv >= 70; // lit waves: long fine strands; the depths: shorter, broader
    const pts = follow(x, y, flow, inHair, lit ? 22 : 13, 1.5, 0.04);
    if (pts.length < 4) continue;
    let mean = 0;
    for (const [qx, qy] of pts) mean += at(field, qx, qy);
    // in the lit waves a share of the strands run a level darker: a
    // highlight is many strands with dark gaps, not one flat light band
    const Lm = mean / pts.length;
    const k = levelOf(Lm) - (lit && rnd() < 0.38 ? 1 : 0);
    const cc = params.hair.curve[Math.max(0, Math.min(params.hair.curve.length - 1, k))];
    g.strokeStyle = jitter([cc[0], cc[1], cc[2]], 6);
    g.globalAlpha = lit ? 0.5 + rnd() * 0.25 : 0.3 + rnd() * 0.2;
    g.lineWidth = lit ? 1.0 + rnd() * 0.5 : 1.5 + rnd() * 1.1;
    g.beginPath();
    g.moveTo(pts[0][0], pts[0][1]);
    for (let k = 1; k < pts.length; k++) g.lineTo(pts[k][0], pts[k][1]);
    g.stroke();
    n++;
  }
  use.counts.hair = n;
  await push({ id: 'p-hair-strokes', name: '头发·发丝笔触（顺发流）', above: 'p-hair-t5', clipTo: 'p-hair', opacity: 0.8 }, cv);
}

// --- SKIN: dabs along the form -------------------------------------------------
{
  const region = binOf(await grayOf('skin.region.png'));
  const field = await grayOf('skin.field.png', 255);
  const inside = erode(region, W, H, 4); // dabs stop short of the region's edge (at the edge they fringed the neckline)
  // no dab lands on the features: they are painted shapes of their own
  const feat = new Float32Array(N);
  const featCls = new Set<number>([CLS.browA, CLS.browB, CLS.eyeA, CLS.eyeB, CLS.lipUpper, CLS.lipLower]);
  for (let i = 0; i < N; i++) feat[i] = featCls.has(labels[i]) ? 1 : 0;
  const noDab = dilate(feat, W, H, 7);
  const calm = gaussFloat(field, W, H, 5); // the colour is chosen from a calmer field: larger, quieter blocks
  const iso = isophotesOf(field, 7);
  // the brush: an irregular round load with faint bristle streaks, pre-tinted
  // per palette colour (a small untransformed canvas, so source-in is safe)
  const brushAlpha = createCanvas(64, 64);
  { const bg = brushAlpha.getContext('2d'), id = bg.createImageData(64, 64);
    for (let y = 0; y < 64; y++) for (let x = 0; x < 64; x++) {
      const dx = (x - 31.5) / 31.5, dy = (y - 31.5) / 31.5, r = Math.hypot(dx, dy), phi = Math.atan2(dy, dx);
      const edge = 1 + 0.09 * Math.sin(5 * phi + 0.7) + 0.05 * Math.sin(9 * phi + 2.1);
      const t = clamp((r / edge - 0.25) / 0.75, 0, 1);
      const bristle = 1 - 0.2 * (0.5 + 0.5 * Math.sin(dy * 9.5 + 0.4)) * clamp(r * 1.4, 0, 1);
      const a = (1 - t * t * (3 - 2 * t)) * bristle;
      id.data[(y * 64 + x) * 4] = 255; id.data[(y * 64 + x) * 4 + 1] = 255; id.data[(y * 64 + x) * 4 + 2] = 255; id.data[(y * 64 + x) * 4 + 3] = Math.round(a * 255);
    }
    bg.putImageData(id, 0, 0);
  }
  const brushes = new Map<string, import('@napi-rs/canvas').Canvas>();
  const brush = (css: string): import('@napi-rs/canvas').Canvas => {
    let c = brushes.get(css);
    if (!c) {
      c = createCanvas(64, 64);
      const cg = c.getContext('2d');
      cg.drawImage(brushAlpha, 0, 0);
      cg.globalCompositeOperation = 'source-in';
      cg.fillStyle = css;
      cg.fillRect(0, 0, 64, 64);
      brushes.set(css, c);
    }
    return c;
  };
  const cv = createCanvas(W, H), g = cv.getContext('2d');
  let n = 0;
  const exact = curveAt('skin');
  const levelOfSkin = nearestLevel('skin');
  for (const [x, y] of seeds(inside, 6)) {
    if (at(noDab, x, y) > 0.5) continue;
    if (at(iso.strength, x, y) > 3) continue; // a stroke across a sharp shading edge straddles two tones: it speckles
    const Lv = at(calm, x, y), e0 = exact(Lv);
    // none in the dark of a crease (the nostrils, the shadow under the jaw): a
    // dark stroke there is a smear — the photo's nostrils came out as commas
    if (Lv < 150) continue;
    // a visible stroke: the palette's colour (a quarter of the strokes one
    // level off, for life) over half the exact curve colour. The first
    // version was tuned so soft against blotchiness that a cold judge saw
    // "no brush strokes at all".
    const k = levelOfSkin(Lv) + (rnd() < 0.25 ? (rnd() < 0.5 ? 1 : -1) : 0);
    const cc = params.skin.curve[Math.max(0, Math.min(params.skin.curve.length - 1, k))];
    const css = jitter([cc[0] * 0.6 + e0[0] * 0.4, cc[1] * 0.6 + e0[1] * 0.4, cc[2] * 0.6 + e0[2] * 0.4], 6);
    // long along the isophote where the neighbourhood agrees on a direction,
    // round where the form is flat
    const agree = clamp((at(iso.rel, x, y) - 0.1) / 0.5, 0, 1);
    const rx = 11 + rnd() * 9, ry = rx * (0.9 - 0.62 * agree);
    const psi = 0.5 * Math.atan2(at(iso.sy, x, y), at(iso.cx, x, y));
    g.save();
    g.globalAlpha = 0.42 + rnd() * 0.2;
    g.translate(x, y);
    g.rotate(psi);
    g.drawImage(brush(css), -rx, -ry, rx * 2, ry * 2);
    g.restore();
    n++;
  }
  use.counts.skin = n;
  await push({ id: 'p-skin-strokes', name: '肤色·笔触（顺形体）', above: 'p-skin-blush', clipTo: 'p-skin', opacity: 0.72 }, cv);
}

// --- CLOTH: long strokes along the fabric --------------------------------------
{
  const region = binOf(await grayOf('cloth.region.png'));
  const field = await grayOf('cloth.field.png', 255);
  const inside = erode(region, W, H, 4);
  const pal = paletteFor('cloth');
  const flow = isophotesOf(field, 9);
  const cv = createCanvas(W, H), g = cv.getContext('2d');
  g.lineCap = 'round'; g.lineJoin = 'round';
  const inCloth = (x: number, y: number): boolean => x >= 1 && y >= 1 && x < W - 1 && y < H - 1 && at(inside, x, y) > 0.5;
  let n = 0;
  for (const [x, y] of seeds(inside, 6.5)) {
    const pts = follow(x, y, flow, inCloth, 16, 2.2, 0.0);
    if (pts.length < 4) continue;
    let mean = 0;
    for (const [qx, qy] of pts) mean += at(field, qx, qy);
    g.strokeStyle = jitter(pal(mean / pts.length), 5);
    g.globalAlpha = 0.22 + rnd() * 0.18;
    g.lineWidth = 3 + rnd() * 2.5;
    g.beginPath();
    g.moveTo(pts[0][0], pts[0][1]);
    for (let k = 1; k < pts.length; k++) g.lineTo(pts[k][0], pts[k][1]);
    g.stroke();
    n++;
  }
  use.counts.cloth = n;
  await push({ id: 'p-cloth-strokes', name: '上衣·笔触', above: 'p-cloth-t2', clipTo: 'p-cloth', opacity: 0.5 }, cv);
}

console.log('strokes (seed ' + SEED + '):', JSON.stringify(use.counts));
const full = await renderProjectPng(loadProject(ROOT));
writeFileSync('demo/genesis-face/paint-h-full.png', full);
const img = await loadImage(full);
const view = createCanvas(Math.round(W * 0.72), Math.round(H * 0.72));
view.getContext('2d').drawImage(img, 0, 0, view.width, view.height);
const out = `demo/genesis-face/paint-h-view-${Date.now() % 100000}.png`;
writeFileSync(out, view.toBuffer('image/png'));
console.log(out);
