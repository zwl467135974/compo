/**
 * genesis-face-aov — the AOV (Arbitrary Output Variable) layered render.
 *
 * Instead of one-shot "geometry + Lambert = colour", renders the face as
 * MULTIPLE passes (AOVs), each saved as a separate layer in a compo
 * project, composited with the specified blending modes. This is how a
 * senior retoucher builds a face — and how a modern render engine outputs.
 *
 * The 11 AOV layers (per the GPT analysis, mapped to compo ops):
 *  1 Base Skin       Normal      100%   the faceTemplate underpainting
 *  2 Warm Shadow     Multiply    28%    warm shadow, not Lambert black
 *  3 Skin Redness    Soft Light  22%    nose tip/cheeks/chin blood colour
 *  4 Yellow Variation Color      15%    forehead/temples/jaw yellow cast
 *  5 Micro Colour    Soft Light   8%    random colour breaking uniformity
 *  6 Pore Texture    Overlay     15%    pore + micro texture
 *  7 Micro Bump      Soft Light   8%    micro normal variation
 *  8 Specular Large  Screen      18%    the forehead/nose bridge soft specular
 *  9 Specular Micro  Linear Dodge 5%    scattered micro specular dots
 * 10 Fine Grain       Soft Light   7%    camera sensor grain
 * 11 Curves           Normal     100%   the final grade
 *
 * Run: npx tsx scripts/genesis-face-aov.ts
 */
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { applyOps } from '../src/ops.js';
import { loadProject } from '../src/loader.js';
import { renderProjectPng } from '../src/render.js';
import { renderHead } from '../src/paint/facetemplate.js';

const DIR = resolve('demo', 'genesis-face', 'aov');
rmSync(DIR, { recursive: true, force: true });
mkdirSync(join(DIR, 'images'), { recursive: true });

const W = 460, H = 620;

// ---- render each AOV as a separate grayscale/colour layer ----

// helper: a blank canvas
const blank = (): [ReturnType<typeof createCanvas>, CanvasRenderingContext2D] => {
  const c = createCanvas(W, H);
  return [c, c.getContext('2d')];
};

type Canvas = ReturnType<typeof createCanvas>;

// AOV 1: Base Skin — the faceTemplate with the skin ramp but NO features
const [baseCv, baseCtx] = blank();
{
  const id = baseCtx.createImageData(W, H);
  renderHead(id.data, W, H, { w: W, h: H, mode: 'render', turn: 0, lightDeg: 90, elev: 40, ambient: 0.62 });
  baseCtx.putImageData(id, 0, 0);
}
const basePng = join(DIR, 'images', 'aov-base.png');
writeFileSync(basePng, baseCv.toBuffer('image/png'));

// AOV 2: Warm Shadow — the shadow zones tinted warm (not Lambert black)
const [wsCv, wsCtx] = blank();
{
  wsCtx.fillStyle = 'rgb(150, 120, 110)';
  wsCtx.fillRect(0, 0, W, H);
}
const wsPng = join(DIR, 'images', 'aov-warm-shadow.png');
writeFileSync(wsPng, wsCv.toBuffer('image/png'));

// AOV 3: Skin Redness — the blood colour zones (nose tip, cheeks, chin)
const [redCv, redCtx] = blank();
{
  redCtx.fillStyle = 'rgb(235, 175, 165)';
  // the nose tip
  redCtx.beginPath();
  redCtx.ellipse(235, 402, 28, 22, 0, 0, Math.PI * 2);
  redCtx.fill();
  // the left cheek
  redCtx.beginPath();
  redCtx.ellipse(160, 380, 42, 36, 0, 0, Math.PI * 2);
  redCtx.fill();
  // the right cheek
  redCtx.beginPath();
  redCtx.ellipse(310, 380, 42, 36, 0, 0, Math.PI * 2);
  redCtx.fill();
  // the chin
  redCtx.beginPath();
  redCtx.ellipse(235, 500, 26, 20, 0, 0, Math.PI * 2);
  redCtx.fill();
}
const redPng = join(DIR, 'images', 'aov-redness.png');
writeFileSync(redPng, redCv.toBuffer('image/png'));

// AOV 4: Yellow Variation — the forehead/temples/jaw yellow cast
const [yelCv, yelCtx] = blank();
{
  yelCtx.fillStyle = 'rgb(228, 205, 160)';
  // the forehead
  yelCtx.beginPath();
  yelCtx.ellipse(235, 220, 80, 50, 0, 0, Math.PI * 2);
  yelCtx.fill();
  // the left temple
  yelCtx.beginPath();
  yelCtx.ellipse(120, 250, 30, 45, 0, 0, Math.PI * 2);
  yelCtx.fill();
  // the right temple
  yelCtx.beginPath();
  yelCtx.ellipse(350, 250, 30, 45, 0, 0, Math.PI * 2);
  yelCtx.fill();
  // the jaw
  yelCtx.beginPath();
  yelCtx.ellipse(235, 480, 40, 30, 0, 0, Math.PI * 2);
  yelCtx.fill();
}
const yelPng = join(DIR, 'images', 'aov-yellow.png');
writeFileSync(yelPng, yelCv.toBuffer('image/png'));

// AOV 5: Micro Colour Variation — random soft colour blobs (not uniform)
const [mcv, mctx] = blank();
{
  // deterministic random soft blobs (seeded)
  let seed = 42;
  const rand = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  for (let i = 0; i < 40; i++) {
    const bx = 100 + rand() * 260;
    const by = 150 + rand() * 350;
    const br = 15 + rand() * 30;
    const hue = rand() > 0.5 ? 'rgba(200,170,155,' : 'rgba(180,160,165,';
    mctx.fillStyle = hue + (0.06 + rand() * 0.06) + ')';
    mctx.beginPath();
    mctx.arc(bx, by, br, 0, Math.PI * 2);
    mctx.fill();
  }
}
const mcPng = join(DIR, 'images', 'aov-micro-colour.png');
writeFileSync(mcPng, mcv.toBuffer('image/png'));

// AOV 6: Pore Texture — the micro noise pattern (not uniform noise)
const [poreCv, poreCtx] = blank();
{
  const pid = poreCtx.createImageData(W, H);
  const pd = pid.data;
  let seed = 12345;
  const rand = () => { seed = (seed * 48271) % 2147483647; return seed / 2147483647; };
  for (let i = 0; i < W * H; i++) {
    const v = Math.round(128 + (rand() - 0.5) * 30);
    pd[i * 4] = v; pd[i * 4 + 1] = v; pd[i * 4 + 2] = v; pd[i * 4 + 3] = 255;
  }
  poreCtx.putImageData(pid, 0, 0);
}
const porePng = join(DIR, 'images', 'aov-pore.png');
writeFileSync(porePng, poreCv.toBuffer('image/png'));

// AOV 7: Micro Bump — the micro normal variation (grayscale)
const [bumpCv, bumpCtx] = blank();
{
  const bid = bumpCtx.createImageData(W, H);
  const bd = bid.data;
  let seed = 54321;
  const rand = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  for (let i = 0; i < W * H; i++) {
    const v = Math.round(128 + (rand() - 0.5) * 20);
    bd[i * 4] = v; bd[i * 4 + 1] = v; bd[i * 4 + 2] = v; bd[i * 4 + 3] = 255;
  }
  bumpCtx.putImageData(bid, 0, 0);
}
const bumpPng = join(DIR, 'images', 'aov-bump.png');
writeFileSync(bumpPng, bumpCv.toBuffer('image/png'));

// AOV 8: Specular Large — the soft large specular (forehead + nose bridge)
const [slCv, slCtx] = blank();
{
  // the forehead band
  const fg = slCtx.createRadialGradient(235, 190, 10, 235, 190, 80);
  fg.addColorStop(0, 'rgba(255,250,245,0.5)');
  fg.addColorStop(1, 'rgba(255,250,245,0)');
  slCtx.fillStyle = fg;
  slCtx.fillRect(155, 110, 160, 160);
  // the nose bridge band
  const ng = slCtx.createLinearGradient(220, 280, 250, 380);
  ng.addColorStop(0, 'rgba(255,252,248,0.3)');
  ng.addColorStop(0.5, 'rgba(255,252,248,0.15)');
  ng.addColorStop(1, 'rgba(255,252,248,0)');
  slCtx.fillStyle = ng;
  slCtx.fillRect(220, 280, 30, 100);
}
const slPng = join(DIR, 'images', 'aov-spec-large.png');
writeFileSync(slPng, slCv.toBuffer('image/png'));

// AOV 9: Specular Micro — scattered tiny bright dots (deterministic)
const [smCv, smCtx] = blank();
{
  let seed = 98765;
  const rand = () => { seed = (seed * 48271) % 2147483647; return seed / 2147483647; };
  // scatter ~120 micro dots on the forehead/nose/cheekbone zones
  for (let i = 0; i < 120; i++) {
    const zone = i % 3;
    const zx = zone === 0 ? 100 : zone === 1 ? 235 : 370;
    const dx = (rand() - 0.5) * 80;
    const dy = 140 + rand() * 180;
    const r = 1 + rand() * 1.5;
    smCtx.fillStyle = `rgba(255,253,248,${0.15 + rand() * 0.15})`;
    smCtx.beginPath();
    smCtx.arc(zx + dx, dy, r, 0, Math.PI * 2);
    smCtx.fill();
  }
}
const smPng = join(DIR, 'images', 'aov-spec-micro.png');
writeFileSync(smPng, smCv.toBuffer('image/png'));

// AOV 10: Fine Grain — camera sensor grain (deterministic)
const [grCv, grCtx] = blank();
{
  const gid = grCtx.createImageData(W, H);
  const gd = gid.data;
  let seed = 999;
  const rand = () => { seed = (seed * 48271) % 2147483647; return seed / 2147483647; };
  for (let i = 0; i < W * H; i++) {
    const v = Math.round(128 + (rand() - 0.5) * 18);
    gd[i * 4] = v; gd[i * 4 + 1] = v; gd[i * 4 + 2] = v; gd[i * 4 + 3] = 255;
  }
  grCtx.putImageData(gid, 0, 0);
}
const grPng = join(DIR, 'images', 'aov-grain.png');
writeFileSync(grPng, grCv.toBuffer('image/png'));

// ---- assemble the compo project with the AOV layers ----
writeFileSync(join(DIR, 'manifest.json'), JSON.stringify({
  format: 'compo-project', version: 13, canvas: { width: W, height: H }, layers: [],
}));

await applyOps(DIR, [
  { op: 'addLayer', layer: { id: 'aov-base', kind: 'image', name: '1-Base Skin' }, imageSource: basePng },
  { op: 'addLayer', layer: { id: 'aov-warm-shadow', kind: 'image', name: '2-Warm Shadow', blendMode: 'multiply', opacity: 0.28 }, imageSource: wsPng },
  { op: 'addLayer', layer: { id: 'aov-redness', kind: 'image', name: '3-Skin Redness', blendMode: 'soft-light', opacity: 0.22 }, imageSource: redPng },
  { op: 'addLayer', layer: { id: 'aov-yellow', kind: 'image', name: '4-Yellow Variation', blendMode: 'color', opacity: 0.15 }, imageSource: yelPng },
  { op: 'addLayer', layer: { id: 'aov-micro-colour', kind: 'image', name: '5-Micro Colour', blendMode: 'soft-light', opacity: 0.08 }, imageSource: mcPng },
  { op: 'addLayer', layer: { id: 'aov-pore', kind: 'image', name: '6-Pore Texture', blendMode: 'overlay', opacity: 0.15 }, imageSource: porePng },
  { op: 'addLayer', layer: { id: 'aov-bump', kind: 'image', name: '7-Micro Bump', blendMode: 'soft-light', opacity: 0.08 }, imageSource: bumpPng },
  { op: 'addLayer', layer: { id: 'aov-spec-large', kind: 'image', name: '8-Specular Large', blendMode: 'screen', opacity: 0.18 }, imageSource: slPng },
  { op: 'addLayer', layer: { id: 'aov-spec-micro', kind: 'image', name: '9-Specular Micro', blendMode: 'linear-dodge', opacity: 0.05 }, imageSource: smPng },
  { op: 'addLayer', layer: { id: 'aov-grain', kind: 'image', name: '10-Fine Grain', blendMode: 'soft-light', opacity: 0.07 }, imageSource: grPng },
]);

const proj = loadProject(DIR);
const outPng = await renderProjectPng(proj);
writeFileSync(resolve('demo/genesis-face', 'face-aov.png'), outPng);
console.log('face-aov.png shipped', outPng.length, 'bytes — 10 AOV layers');
process.exit(0);