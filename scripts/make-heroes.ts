/**
 * The README hero artworks — three refined pieces rendered ENTIRELY through
 * the engine (ops + adjustments), proving the CLI's compositional depth.
 * Each piece is a real project: layered paints, adjustment stacks, and a
 * finishing pass, rendered at 1920×1200.
 *   npx tsx scripts/make-heroes.ts dusk      → docs/assets/hero-dusk.png
 *   npx tsx scripts/make-heroes.ts aurora    → docs/assets/hero-aurora.png
 *   npx tsx scripts/make-heroes.ts flow      → docs/assets/hero-flow.png (16-bit deep)
 *   npx tsx scripts/make-heroes.ts all
 */
import { createCanvas } from '@napi-rs/canvas';
import { mkdirSync, mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { applyOps, type Op } from '../src/ops.js';
import { loadProject } from '../src/loader.js';
import { renderProjectPng } from '../src/render.js';
import { encodePng16 } from '../src/png16.js';
import { planeToUint16 } from '../src/deepcompose.js';
import { makeStyleWarp, applyWarp } from '../editor/src/text-warp.js';

const W = 1920;
const H = 1200;
const outDir = 'docs/assets';
mkdirSync(outDir, { recursive: true });

let seed = 20261111;
const rnd = (): number => {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff;
  return seed / 0x7fffffff;
};

function projDir(name: string): string {
  const dir = mkdtempSync(join(tmpdir(), `compo-hero-${name}-`));
  mkdirSync(join(dir, 'images'), { recursive: true });
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(
    { format: 'compo-project', version: 9, canvas: { width: W, height: H }, layers: [] }) + '\n');
  return dir;
}

async function stage(dir: string, file: string, canvas: import('@napi-rs/canvas').Canvas): Promise<string> {
  const rel = `images/${file}`;
  writeFileSync(join(dir, rel), await canvas.toBuffer('image/png'));
  return rel;
}

function paint(fn: (c: import('@napi-rs/canvas').SKRSContext2D) => void, w = W, h = H): import('@napi-rs/canvas').Canvas {
  const cv = createCanvas(w, h);
  fn(cv.getContext('2d'));
  return cv;
}

// a jagged mountain ridge polygon (seeded peaks, atmospheric color)
function ridgePath(c: import('@napi-rs/canvas').CanvasRenderingContext2D, base: number, amp: number, col: string, jag = 14): void {
  c.fillStyle = col;
  c.beginPath();
  c.moveTo(0, H);
  for (let i = 0; i <= jag; i++) c.lineTo((W * i) / jag, base - amp * (0.2 + 0.8 * rnd()));
  c.lineTo(W, H);
  c.closePath();
  c.fill();
}

// a warped CJK/latin title rendered through the editor's own envelope math
function warpedTitle(text: string, font: string, col: string, box: [number, number, number, number], arc: number): import('@napi-rs/canvas').Canvas {
  return paint((c) => {
    c.fillStyle = col;
    c.textBaseline = 'top';
    c.font = font;
    let x = 0;
    const warp = makeStyleWarp('arc', arc, 0, 0, false, box)!;
    for (const ch of text) {
      const cw = c.measureText(ch).width;
      // the glyph origin sits INSIDE the warp box (a point on the arc band);
      // the tangent samples a/b sit 2/4px AHEAD of p — b at p.x would read
      // atan2(0,-2) = 180° and flip every glyph upside down
      const p = applyWarp(warp, box[0] + 380 + x, box[1] + 250);
      const a = applyWarp(warp, box[0] + 382 + x, box[1] + 250);
      const b = applyWarp(warp, box[0] + 384 + x, box[1] + 250);
      c.save();
      c.translate(p[0], p[1]);
      c.rotate(Math.atan2(b[1] - a[1], b[0] - a[0]));
      c.fillText(ch, 0, 0);
      c.restore();
      x += cw + 10;
    }
  });
}

async function finish(dir: string, out: string): Promise<void> {
  await applyOps(dir, [
    // the finishing pass: an S-curve, tonal separation, then grain+vignette
    { op: 'addLayer', layer: { id: 'grade', name: '调色', kind: 'adjustment', adjustment: { type: 'curves', points: [{ x: 0, y: 0 }, { x: 64, y: 56 }, { x: 128, y: 132 }, { x: 196, y: 208 }, { x: 255, y: 255 }] } } },
    // fine 1px grain at low amount — chunky 2px grain read as TV static
    // once zoomed and lifted the shadows gray
    { op: 'addLayer', layer: { id: 'grain', name: '颗粒', kind: 'adjustment', adjustment: { type: 'grain', amount: 4, size: 1, seed: 42 } } },
    { op: 'addLayer', layer: { id: 'vig', name: '暗角', kind: 'adjustment', adjustment: { type: 'vignette', amount: 0.42, feather: 0.62 } } },
  ] as unknown as Op[]);
  const p = await loadProject(dir);
  const png = await renderProjectPng(p);
  writeFileSync(join(outDir, out), png);
  console.log(`${out} — ${(readFileSync(join(outDir, out)).length / 1e6).toFixed(2)} MB`);
}

// ---- piece 1: 山间暮色 (the cinematic mountain dusk) ----------------------

async function dusk(): Promise<void> {
  const dir = projDir('dusk');
  // the sky: deep blue → violet → burnt orange at the horizon
  const sky = await stage(dir, 'sky.png', paint((c) => {
    const g = c.createLinearGradient(0, 0, 0, H * 0.66);
    g.addColorStop(0, '#141c38');
    g.addColorStop(0.42, '#3a3058');
    g.addColorStop(0.72, '#8a5262');
    g.addColorStop(0.92, '#d8865a');
    g.addColorStop(1, '#f2b26a');
    c.fillStyle = g;
    // the dusk haze continues below the horizon stop (the layer spans the
    // full canvas — no see-through gap between horizon and ridges)
    const low = c.createLinearGradient(0, H * 0.66 - 2, 0, H);
    low.addColorStop(0, '#9a6a58');
    low.addColorStop(0.45, '#4c3450');
    low.addColorStop(1, '#1e1440');
    c.fillStyle = low;
    c.fillRect(0, H * 0.66 - 2, W, H * 0.34 + 4);
    c.fillStyle = g;
    c.fillRect(0, 0, W, H * 0.66);
    // thin high clouds catching the light
    for (let i = 0; i < 9; i++) {
      const y = 140 + rnd() * 330;
      const x = rnd() * W;
      const w = 180 + rnd() * 420;
      const cl = c.createLinearGradient(x, y, x + w, y);
      cl.addColorStop(0, 'rgba(255,190,150,0)');
      cl.addColorStop(0.5, `rgba(255,196,158,${0.1 + rnd() * 0.16})`);
      cl.addColorStop(1, 'rgba(255,190,150,0)');
      c.fillStyle = cl;
      c.fillRect(x, y, w, 3 + rnd() * 8);
    }
  }));
  // the sun: bloom + disc, low over the horizon line
  const sun = await stage(dir, 'sun.png', paint((c) => {
    const sx = W * 0.63, sy = H * 0.55;
    const bloom = c.createRadialGradient(sx, sy, 6, sx, sy, 320);
    bloom.addColorStop(0, 'rgba(255,232,180,1)');
    bloom.addColorStop(0.12, 'rgba(255,210,140,0.65)');
    bloom.addColorStop(0.4, 'rgba(255,180,120,0.22)');
    bloom.addColorStop(1, 'rgba(255,170,110,0)');
    c.fillStyle = bloom;
    c.fillRect(sx - 340, sy - 340, 680, 680);
    const disc = c.createRadialGradient(sx - 5, sy - 5, 4, sx, sy, 40);
    disc.addColorStop(0, 'rgba(255,250,235,1)');
    disc.addColorStop(0.6, 'rgba(255,236,190,0.95)');
    disc.addColorStop(1, 'rgba(255,225,170,0)');
    c.fillStyle = disc;
    c.beginPath();
    c.arc(sx, sy, 40, 0, Math.PI * 2);
    c.fill();
  }));
  // four ridges with atmospheric perspective, far to near
  const ridges = await stage(dir, 'ridges.png', paint((c) => {
    ridgePath(c, H * 0.6, 190, 'rgba(122,86,110,0.85)');
    ridgePath(c, H * 0.66, 150, 'rgba(84,60,92,0.92)');
    ridgePath(c, H * 0.72, 190, 'rgba(52,38,66,0.96)');
    ridgePath(c, H * 0.8, 240, 'rgba(30,22,44,1)');
  }));
  // the lake: mirror gradient + sun streak + horizontal shimmer
  const lakeH = Math.round(H - H * 0.78);
  const lake = await stage(dir, 'lake.png', paint((c) => {
    const lh = lakeH;
    const g = c.createLinearGradient(0, 0, 0, lh);
    g.addColorStop(0, '#d88a5e');
    g.addColorStop(0.3, '#6a4460');
    g.addColorStop(1, '#181430');
    c.fillStyle = g;
    c.fillRect(0, 0, W, lh);
    const y0 = 0;
    c.save();
    c.translate(0, y0);
    // the sun's reflection column: horizontal alpha fade, no hard edges
    const cxw = W * 0.63;
    for (let i = 0; i < 5; i++) {
      const w = W * (0.05 + i * 0.035);
      const col = c.createLinearGradient(cxw - w / 2, 0, cxw + w / 2, 0);
      col.addColorStop(0, 'rgba(255,200,130,0)');
      col.addColorStop(0.5, `rgba(255,200,130,${0.3 - i * 0.045})`);
      col.addColorStop(1, 'rgba(255,200,130,0)');
      c.fillStyle = col;
      c.fillRect(cxw - w / 2, 0, w, lh);
    }
    // shimmer strokes
    for (let i = 0; i < 60; i++) {
      const y = rnd() * lh;
      const len = 40 + rnd() * 220;
      c.fillStyle = `rgba(255,206,150,${0.04 + rnd() * 0.14})`;
      c.fillRect(W * 0.5 - len / 2 + (rnd() - 0.5) * 160, y, len, 1.6 + rnd() * 2.2);
    }
    c.restore();
  }, W, lakeH));
  // the birds: dark brush strokes
  const birds = await stage(dir, 'birds.png', paint((c) => {
    c.strokeStyle = 'rgba(20,16,30,0.85)';
    for (const [bx, by, s] of [[W * 0.3, H * 0.3, 1], [W * 0.36, H * 0.27, 0.8], [W * 0.33, H * 0.33, 0.7], [W * 0.44, H * 0.24, 0.9], [W * 0.5, H * 0.29, 0.65]] as Array<[number, number, number]>) {
      c.lineWidth = 2.4 * s;
      c.beginPath();
      c.moveTo(bx - 14 * s, by);
      c.quadraticCurveTo(bx - 6 * s, by - 8 * s, bx, by);
      c.quadraticCurveTo(bx + 6 * s, by - 8 * s, bx + 14 * s, by);
      c.stroke();
    }
  }));
  // the warped title with a soft dark plate behind it
  const title = await stage(dir, 'title.png', paint((c) => {
    const plate = c.createLinearGradient(0, 60, 0, 340);
    plate.addColorStop(0, 'rgba(12,10,26,0)');
    plate.addColorStop(0.5, 'rgba(12,10,26,0.34)');
    plate.addColorStop(1, 'rgba(12,10,26,0)');
    c.fillStyle = plate;
    c.fillRect(W * 0.08, 60, W * 0.6, 300);
    const warped = warpedTitle('暮 色 湖 光', '700 110px "Microsoft YaHei", system-ui, sans-serif', 'rgba(255,246,228,0.96)', [140, 90, 900, 260], 14);
    c.drawImage(warped, 0, 0);
    c.fillStyle = 'rgba(255,222,170,0.85)';
    c.font = '400 30px "Microsoft YaHei", system-ui, sans-serif';
    c.fillText('—— 由 compo 引擎渲染 · 全程 ops 驱动', W * 0.16, 762);
  }));
  const r0 = projDir('dusk-r');
  mkdirSync(join(r0, 'images'), { recursive: true });
  for (const f of ['sky', 'sun', 'ridges', 'lake', 'birds', 'title']) {
    writeFileSync(join(r0, 'images', f + '.png'), readFileSync(join(dir, 'images', f + '.png')));
  }
  // stage everything bottom→top (sky → sun → ridges → lake → birds → title)
  const ops = [
    { op: 'addLayer', layer: { id: 'sky', name: '天空', kind: 'image', imageFile: sky, transform: { x: 0, y: 0, width: W, height: Math.round(H * 0.66) } } },
    { op: 'addLayer', layer: { id: 'sun', name: '太阳', kind: 'image', imageFile: sun, transform: { x: 0, y: 0, width: W, height: H } } },
    { op: 'addLayer', layer: { id: 'ridges', name: '远山', kind: 'image', imageFile: ridges, transform: { x: 0, y: 0, width: W, height: H } } },
    { op: 'addLayer', layer: { id: 'lake', name: '湖面', kind: 'image', imageFile: lake, transform: { x: 0, y: Math.round(H * 0.78), width: W, height: H - Math.round(H * 0.78) } } },
    { op: 'updateLayer', id: 'lake', patch: { adjustment: { type: 'wave', generators: 2, wavelength: [90, 240], amplitude: [3, 9], shape: 'sine', seed: 31 } } },
    { op: 'addLayer', layer: { id: 'birds', name: '飞鸟', kind: 'image', imageFile: birds, transform: { x: 0, y: 0, width: W, height: H } } },
    { op: 'addLayer', layer: { id: 'title', name: '标题', kind: 'image', imageFile: title, transform: { x: 0, y: 0, width: W, height: H } } },
    // the cinematic pass: the sun drives an anamorphic streak, bloom lifts
    // the glow, then the finishing stack lands on top
    { op: 'addLayer', layer: { id: 'flare', name: '镜头光效', kind: 'adjustment', adjustment: { type: 'lens-effects', effect: 'anamorphic', threshold: 82, flareAmount: 46, flareLength: 34, flareBlue: 26, starAmount: 0, starLength: 12, starPoints: 6, starAngle: 15, mistStrength: 0, mistSize: 30, prismAmount: 0, prismCopies: 5, prismOffset: 6, prismAngle: 180, prismBlur: 0, prismFringe: 30, bokehRadius: 2, bokehBrightness: 50, bokehRing: 100, bokehShape: 'round' } } },
    { op: 'addLayer', layer: { id: 'bloom', name: '辉光', kind: 'adjustment', adjustment: { type: 'bloom', size: 60, threshold: 168, intensity: 0.5 } } },
    { op: 'addLayer', layer: { id: 'tonal', name: '色调对比', kind: 'adjustment', adjustment: { type: 'tonal-contrast', highlight: 16, mid: 10, shadow: 14 } } },
  ] as unknown as Op[];
  await applyOps(r0, ops);
  await finish(r0, 'hero-dusk.png');
  // DEBUG dump
  for (const f of ['sky', 'sun', 'ridges', 'lake', 'birds', 'title']) {
    writeFileSync(`scratch/hero-dbg-${f}.png`, readFileSync(join(r0, 'images', f + '.png')));
  }
  const { probeProject: pp2 } = await import('../src/probe.js');
  const dbg = await pp2(r0, { points: [{ x: 960, y: 545 }, { x: 960, y: 620 }] });
  console.log('band px:', JSON.stringify(dbg.points.map((q) => [q.r, q.g, q.b, q.a])));
}

// ---- piece 2: 星夜极光 (the aurora night) ---------------------------------

async function aurora(): Promise<void> {
  const dir = projDir('aurora');
  // the night sky: near-black blue + a star field
  const sky = await stage(dir, 'sky.png', paint((c) => {
    const g = c.createLinearGradient(0, 0, 0, H);
    g.addColorStop(0, '#050818');
    g.addColorStop(0.6, '#0a1028');
    g.addColorStop(1, '#101a38');
    c.fillStyle = g;
    c.fillRect(0, 0, W, H);
    for (let i = 0; i < 420; i++) {
      const x = rnd() * W, y = rnd() * H * 0.72;
      const a = 0.25 + rnd() * 0.75;
      const r = rnd() < 0.1 ? 2.2 : 1.1;
      c.fillStyle = `rgba(${210 + rnd() * 45},${215 + rnd() * 40},255,${a})`;
      c.beginPath();
      c.arc(x, y, r, 0, Math.PI * 2);
      c.fill();
    }
    // a band of denser stars (the milky way hint)
    for (let i = 0; i < 160; i++) {
      const t = rnd();
      const x = t * W;
      const y = H * 0.14 + Math.sin(t * 6.2) * 90 + (rnd() - 0.5) * 130;
      c.fillStyle = `rgba(230,235,255,${0.12 + rnd() * 0.4})`;
      c.beginPath();
      c.arc(x, y, 0.6 + rnd() * 0.9, 0, Math.PI * 2);
      c.fill();
    }
  }));
  // the aurora ribbons: three wavy vertical-gradient bands (blurred hard by
  // the field-blur adjustment layer, so they read as glowing curtains)
  const aurora = await stage(dir, 'aurora.png', paint((c) => {
    const band = (yBase: number, amp: number, w: number, c0: string, c1: string, alpha: number): void => {
      c.beginPath();
      c.moveTo(-40, H);
      const top: Array<[number, number]> = [];
      for (let x = -40; x <= W + 40; x += 24) {
        const y = yBase + Math.sin(x * 0.006 + yBase) * amp + Math.sin(x * 0.017 + yBase * 2) * amp * 0.4;
        top.push([x, y]);
      }
      for (const [x, y] of top) c.lineTo(x, y);
      for (let x = top.length - 1; x >= 0; x--) c.lineTo(top[x][0], top[x][1] + w);
      c.lineTo(W + 40, H);
      c.closePath();
      const g = c.createLinearGradient(0, yBase - amp, 0, yBase + w + 40);
      g.addColorStop(0, c0);
      g.addColorStop(1, c1);
      c.globalAlpha = alpha;
      c.fillStyle = g;
      c.fill();
      c.globalAlpha = 1;
    };
    band(H * 0.16, 70, 260, 'rgba(70,240,170,0.95)', 'rgba(20,120,110,0.08)', 1);
    band(H * 0.24, 96, 200, 'rgba(120,240,185,0.72)', 'rgba(60,80,150,0.06)', 0.85);
    band(H * 0.1, 60, 170, 'rgba(190,140,255,0.6)', 'rgba(20,120,110,0.05)', 0.75);
  }));
  // the mountain silhouette + the mirror lake
  const ground = await stage(dir, 'ground.png', paint((c) => {
    ridgePath(c, H * 0.78, 130, 'rgba(6,8,18,1)');
    const lh = H - H * 0.82;
    const g = c.createLinearGradient(0, 0, 0, lh);
    g.addColorStop(0, 'rgba(16,28,52,0.9)');
    g.addColorStop(1, 'rgba(5,8,18,1)');
    c.fillStyle = g;
    c.fillRect(0, H * 0.82, W, lh);
    // the aurora's reflection: dim green smears
    for (let i = 0; i < 26; i++) {
      const y = H * 0.83 + rnd() * (H * 0.16);
      const len = 60 + rnd() * 200;
      const g2 = c.createLinearGradient(W * 0.2 + rnd() * W * 0.5, y, W * 0.2 + rnd() * W * 0.5 + len, y);
      g2.addColorStop(0, 'rgba(60,220,160,0)');
      g2.addColorStop(0.5, `rgba(60,220,160,${0.05 + rnd() * 0.1})`);
      g2.addColorStop(1, 'rgba(60,220,160,0)');
      c.fillStyle = g2;
      c.fillRect(0, y, W, 2 + rnd() * 3);
    }
  }));
  // the moon with a soft halo
  const moon = await stage(dir, 'moon.png', paint((c) => {
    const mx = W * 0.78, my = H * 0.16;
    const halo = c.createRadialGradient(mx, my, 8, mx, my, 130);
    halo.addColorStop(0, 'rgba(235,240,255,0.9)');
    halo.addColorStop(0.18, 'rgba(220,230,255,0.28)');
    halo.addColorStop(1, 'rgba(210,225,255,0)');
    c.fillStyle = halo;
    c.fillRect(mx - 140, my - 140, 280, 280);
    c.fillStyle = '#eef2ff';
    c.beginPath();
    c.arc(mx, my, 34, 0, Math.PI * 2);
    c.fill();
    c.fillStyle = 'rgba(190,200,230,0.5)';
    c.beginPath(); c.arc(mx - 10, my - 8, 6, 0, Math.PI * 2); c.fill();
    c.beginPath(); c.arc(mx + 9, my + 6, 4, 0, Math.PI * 2); c.fill();
    c.beginPath(); c.arc(mx + 2, my + 14, 3, 0, Math.PI * 2); c.fill();
  }));
  const r0 = projDir('aurora-r');
  mkdirSync(join(r0, 'images'), { recursive: true });
  for (const f of ['sky', 'aurora', 'ground', 'moon']) {
    writeFileSync(join(r0, 'images', f + '.png'), readFileSync(join(dir, 'images', f + '.png')));
  }
  await applyOps(r0, [
    { op: 'addLayer', layer: { id: 'sky', name: '星空', kind: 'image', imageFile: sky, transform: { x: 0, y: 0, width: W, height: H } } },
    { op: 'addLayer', layer: { id: 'aurora', name: '极光', kind: 'image', imageFile: aurora, transform: { x: 0, y: 0, width: W, height: H } } },
    // the curtains melt into glow: field blur with graded pins over the band
    { op: 'addLayer', layer: { id: 'aurora-blur', name: '极光辉光', kind: 'adjustment', adjustment: { type: 'field-blur', pins: [{ x: W * 0.2, y: H * 0.1, blur: 46 }, { x: W * 0.5, y: H * 0.3, blur: 26 }, { x: W * 0.8, y: H * 0.12, blur: 52 }] } } },
    { op: 'addLayer', layer: { id: 'ground', name: '山与湖', kind: 'image', imageFile: ground, transform: { x: 0, y: 0, width: W, height: H } } },
    { op: 'addLayer', layer: { id: 'moon', name: '月亮', kind: 'image', imageFile: moon, transform: { x: 0, y: 0, width: W, height: H } } },
  ] as unknown as Op[]);
  // night finish: no S-curve crush (the aurora lives in the darks), lighter
  // grain, softer vignette, bloom tuned to the aurora's level
  await applyOps(r0, [
    { op: 'addLayer', layer: { id: 'bloom', name: '辉光', kind: 'adjustment', adjustment: { type: 'bloom', size: 70, threshold: 60, intensity: 0.5 } } },
    { op: 'addLayer', layer: { id: 'grain', name: '颗粒', kind: 'adjustment', adjustment: { type: 'grain', amount: 4, size: 1, seed: 42 } } },
    { op: 'addLayer', layer: { id: 'vig', name: '暗角', kind: 'adjustment', adjustment: { type: 'vignette', amount: 0.3, feather: 0.75 } } },
  ] as unknown as Op[]);
  const p = await loadProject(r0);
  const png = await renderProjectPng(p);
  writeFileSync(join(outDir, 'hero-aurora.png'), await png);
  console.log(`hero-aurora.png — ${(readFileSync(join(outDir, 'hero-aurora.png')).length / 1e6).toFixed(2)} MB`);
}

// ---- piece 3: 流光 (the deep 16-bit abstract) -----------------------------

async function flow(): Promise<void> {
  const dir = projDir('flow');
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(
    { format: 'compo-project', version: 5, canvas: { width: W, height: H }, layers: [] }) + '\n');
  // the base: a 16-bit field of soft color wells (teal / magenta / amber on
  // near-black) — painted, then handed to the engine as a DEEP layer
  const base = paint((c) => {
    c.fillStyle = '#06070e';
    c.fillRect(0, 0, W, H);
    const well = (x: number, y: number, r: number, c0: string, c1: string): void => {
      const g = c.createRadialGradient(x, y, 0, x, y, r);
      g.addColorStop(0, c0);
      g.addColorStop(0.6, c1);
      g.addColorStop(1, 'rgba(0,0,0,0)');
      c.fillStyle = g;
      c.fillRect(x - r, y - r, r * 2, r * 2);
    };
    well(W * 0.24, H * 0.3, 520, 'rgba(30,220,200,0.8)', 'rgba(20,90,120,0.25)');
    well(W * 0.72, H * 0.24, 460, 'rgba(230,80,180,0.72)', 'rgba(120,30,120,0.22)');
    well(W * 0.58, H * 0.72, 560, 'rgba(255,170,70,0.7)', 'rgba(140,60,40,0.2)');
    well(W * 0.12, H * 0.78, 430, 'rgba(70,120,255,0.66)', 'rgba(30,50,130,0.2)');
    well(W * 0.46, H * 0.5, 380, 'rgba(240,240,255,0.5)', 'rgba(120,130,180,0.14)');
  });
  const deep = await (() => {
    const id = base.getContext('2d').getImageData(0, 0, W, H);
    const plane = new Float32Array(W * H * 4);
    for (let i = 0; i < W * H * 4; i++) plane[i] = (id.data[i] / 255) * (i % 4 === 3 ? 1 : 1.35); // HDR push
    return encodePng16(planeToUint16(plane), W, H);
  })();
  writeFileSync(join(dir, 'images', 'flow.png'), deep);
  const r0 = projDir('flow-r');
  writeFileSync(join(r0, 'manifest.json'), JSON.stringify(
    { format: 'compo-project', version: 5, canvas: { width: W, height: H }, layers: [] }) + '\n');
  mkdirSync(join(r0, 'images'), { recursive: true });
  writeFileSync(join(r0, 'images', 'flow.png'), deep);
  // the wordmark: white compo logotype (painted at the MARK's own size)
  const mark = paint((c) => {
    c.fillStyle = 'rgba(245,248,255,0.94)';
    c.font = '700 120px "Segoe UI", "Microsoft YaHei", system-ui, sans-serif';
    c.textAlign = 'center';
    c.fillText('compo', 380, 120);
    c.font = '400 26px "Microsoft YaHei", system-ui, sans-serif';
    c.fillStyle = 'rgba(245,248,255,0.6)';
    c.fillText('deep color · 16-bit float pipeline', 380, 168);
  }, Math.round(W * 0.4), 190);
  writeFileSync(join(r0, 'images', 'mark.png'), await mark.toBuffer('image/png'));
  // the deep layer flows: wave distorts the wells into bands, a heavy
  // gaussian melts them further, bloom lifts the HDR highlights — all
  // float-direct on the 16-bit plane
  await applyOps(r0, [
    { op: 'addLayer', layer: { id: 'flow', name: '流光', kind: 'image', imageFile: 'images/flow.png', transform: { x: 0, y: 0, width: W, height: H } } },
    { op: 'updateLayer', id: 'flow', patch: { adjustment: { type: 'wave', generators: 2, wavelength: [260, 640], amplitude: [46, 96], shape: 'sine', seed: 77 } } },
    { op: 'addLayer', layer: { id: 'melt', name: '融化', kind: 'adjustment', adjustment: { type: 'gaussian-blur', radius: 34 } } },
    { op: 'addLayer', layer: { id: 'bloom', name: '辉光', kind: 'adjustment', adjustment: { type: 'bloom', size: 90, threshold: 110, intensity: 0.6 } } },
    { op: 'addLayer', layer: { id: 'title', name: '字标', kind: 'image', imageFile: 'images/mark.png', transform: { x: W * 0.3, y: H * 0.42, width: W * 0.4, height: 190 } } },
  ] as unknown as Op[]);
  await finish(r0, 'hero-flow.png'); // the finish adds grain + vignette
}

const which = process.argv[2] ?? 'all';
if (which === 'dusk' || which === 'all') await dusk();
if (which === 'aurora' || which === 'all') await aurora();
if (which === 'flow' || which === 'all') await flow();
console.log('done');
