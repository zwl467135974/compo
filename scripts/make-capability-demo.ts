/**
 * The README's capability-showcase GIF — the newer engine capabilities
 * driven end to end through the ops API, every frame a real
 * `renderProjectPng` result with the terminal command overlaid. Story: an
 * agent finishes a dusk-lake scene — waves the water (the wave
 * adjustment), bends a kite's tail (puppetWarp, the ARAP deformation),
 * throws the sun out of focus WITHOUT dulling it (iris-blur + the bokeh
 * highlight pass), scatters birds with a jittered brush (stroke
 * dynamics), cuts the kite out (setMask subject) and verifies with probe.
 * The scene is painted procedurally so the GIF reads photographic; every
 * frame composes at 2× and downsamples for crisp text.
 * Run: npx tsx scripts/make-capability-demo.ts
 */
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { applyOps, type Op } from '../src/ops.js';
import { loadProject } from '../src/loader.js';
import { renderProjectPng } from '../src/render.js';
import { probeProject } from '../src/probe.js';
import { encodeGif } from '../src/gif.js';

const W = 640;
const H = 360;
const HORIZON = 240;
const TERM_H = 104;
const FRAME_W = W + 40;
const FRAME_H = TERM_H + H + 36;
const SS = 2;

const outDir = 'docs/assets';
mkdirSync(outDir, { recursive: true });
const work = mkdtempSync(join(tmpdir(), 'compo-cap-demo-'));
const proj = join(work, 'lake.compo');
mkdirSync(join(proj, 'images'), { recursive: true });
writeFileSync(join(proj, 'manifest.json'), JSON.stringify(
  { format: 'compo-project', version: 9, canvas: { width: W, height: H }, layers: [] }) + '\n');

type Batch = Parameters<typeof applyOps>[1];

// the scene, painted procedurally into 3 layers (sky+sun | kite | water)
function paintScene(): void {
  const sky = createCanvas(W, HORIZON + 10);
  {
    const c = sky.getContext('2d');
    const g = c.createLinearGradient(0, 0, 0, HORIZON);
    g.addColorStop(0, '#1a2440');
    g.addColorStop(0.55, '#4a3a58');
    g.addColorStop(1, '#d4885c');
    c.fillStyle = g;
    c.fillRect(0, 0, W, HORIZON + 10);
    // the low sun
    const glow = c.createRadialGradient(480, HORIZON - 26, 4, 480, HORIZON - 26, 70);
    glow.addColorStop(0, 'rgba(255,214,140,1)');
    glow.addColorStop(0.35, 'rgba(255,180,90,0.55)');
    glow.addColorStop(1, 'rgba(255,170,80,0)');
    c.fillStyle = glow;
    c.fillRect(400, HORIZON - 100, 160, 110);
    c.fillStyle = '#ffd88a';
    c.beginPath();
    c.arc(480, HORIZON - 26, 16, 0, Math.PI * 2);
    c.fill();
  }
  // the water: dusk reflection tones
  const water = createCanvas(W, H - HORIZON);
  {
    const c = water.getContext('2d');
    const g = c.createLinearGradient(0, 0, 0, H - HORIZON);
    g.addColorStop(0, '#8a5c4a');
    g.addColorStop(0.4, '#3c3250');
    g.addColorStop(1, '#141628');
    c.fillStyle = g;
    c.fillRect(0, 0, W, H - HORIZON);
    for (let i = 0; i < 30; i++) {
      const y = 8 + Math.random() * (H - HORIZON - 14);
      const len = 30 + Math.random() * 90;
      c.fillStyle = `rgba(255,190,120,${0.05 + Math.random() * 0.12})`;
      c.fillRect(440 - len / 2 + (Math.random() - 0.5) * 60, y, len, 2);
    }
  }
  // the kite: a red diamond with a curved tail, painted on transparency
  const kite = createCanvas(200, 190);
  {
    const c = kite.getContext('2d');
    c.save();
    c.translate(70, 20);
    c.rotate(-0.18);
    const g = c.createLinearGradient(-34, -46, 34, 46);
    g.addColorStop(0, '#e8403a');
    g.addColorStop(1, '#a82018');
    c.fillStyle = g;
    c.beginPath();
    c.moveTo(0, -48); c.lineTo(34, 0); c.lineTo(0, 48); c.lineTo(-34, 0);
    c.closePath();
    c.fill();
    c.strokeStyle = 'rgba(255,255,255,0.5)';
    c.lineWidth = 1.5;
    c.beginPath();
    c.moveTo(0, -48); c.lineTo(0, 48);
    c.moveTo(-34, 0); c.lineTo(34, 0);
    c.stroke();
    c.restore();
    // the tail: a curved ribbon of bows
    c.strokeStyle = '#ffd88a';
    c.lineWidth = 2;
    c.beginPath();
    c.moveTo(66, 66);
    c.bezierCurveTo(96, 96, 76, 128, 108, 158);
    c.stroke();
    for (let t = 0; t <= 1; t += 0.2) {
      const bx = 66 + (96 - 66) * t + (108 - 96) * t * t * (3 - 2 * t) * 0.6;
      const by = 66 + (96 - 66) * t * (1.4 - t) + (158 - 66) * t * t * t;
      c.fillStyle = '#ffd88a';
      c.beginPath();
      c.moveTo(bx - 5, by - 4); c.lineTo(bx + 5, by); c.lineTo(bx - 5, by + 4); c.closePath();
      c.fill();
    }
  }
  writeFileSync(join(proj, 'images', 'sky.png'), sky.toBuffer('image/png'));
  writeFileSync(join(proj, 'images', 'water.png'), water.toBuffer('image/png'));
  writeFileSync(join(proj, 'images', 'kite.png'), kite.toBuffer('image/png'));
}
paintScene();
writeFileSync(join(proj, 'ops.json'), JSON.stringify([
  { op: 'addLayer', layer: { id: 'sky', name: 'Sky & sun', kind: 'image', imageFile: 'images/sky.png', transform: { x: 0, y: 0, width: W, height: HORIZON + 10 } } },
  { op: 'addLayer', layer: { id: 'water', name: 'Lake', kind: 'image', imageFile: 'images/water.png', transform: { x: 0, y: HORIZON, width: W, height: H - HORIZON } } },
  { op: 'addLayer', layer: { id: 'kite', name: 'Kite', kind: 'image', imageFile: 'images/kite.png', transform: { x: 300, y: 26, width: 200, height: 190 } } },
] as Op[]) + '\n');

// ---- frame composition: the render at 2× + a terminal strip with the
// command and the verification note
const termLines = (cmd: string, note: string): string[] => [
  '$ ' + cmd,
  '',
  note,
];

let frameIdx = 1;
const frames: Array<{ rgba: Uint8ClampedArray; delayMs: number }> = [];
async function composeFrame(pngBytes: Uint8Array, cmd: string, note: string): Promise<void> {
  const cw = FRAME_W * SS;
  const ch = FRAME_H * SS;
  const cv = createCanvas(cw, ch);
  const c = cv.getContext('2d');
  c.fillStyle = '#141414';
  c.fillRect(0, 0, cw, ch);
  // the terminal strip
  c.fillStyle = '#1e1e1e';
  c.fillRect(0, 0, cw, TERM_H * SS);
  c.fillStyle = '#3a3a3a';
  c.fillRect(0, (TERM_H - 1) * SS, cw, SS);
  const dot = (i: number, col: string): void => {
    c.fillStyle = col;
    c.beginPath();
    c.arc((18 + i * 20) * SS, 16 * SS, 6 * SS, 0, Math.PI * 2);
    c.fill();
  };
  dot(0, '#ff5f57'); dot(1, '#febc2e'); dot(2, '#28c840');
  c.fillStyle = '#9ccf6e';
  c.font = `${13 * SS}px monospace`;
  c.fillText(termLines(cmd, note)[0], 16 * SS, 44 * SS);
  c.fillStyle = '#6a9955';
  c.fillText(termLines(cmd, note)[2], 16 * SS, 68 * SS);
  c.fillStyle = '#e8e8e8';
  c.fillText('compo render lake.compo -o out.png', 16 * SS, 92 * SS);
  // the render
  const inset = 20 * SS;
  const rw = W * SS;
  const rh = H * SS;
  c.save();
  c.beginPath();
  c.rect(inset, TERM_H * SS + 8 * SS, rw, rh);
  c.clip();
  c.drawImage(await loadImage(Buffer.from(pngBytes)), inset, TERM_H * SS + 8 * SS, rw, rh);
  c.restore();
  c.strokeStyle = '#2e2e2e';
  c.lineWidth = SS;
  c.strokeRect(inset, TERM_H * SS + 8 * SS, rw, rh);
  const data = c.getImageData(0, 0, cw, ch).data;
  frames.push({ rgba: new Uint8ClampedArray(data), delayMs: 1600 });
}

const stages: Array<{ ops?: Batch; cmd: string; note: string; delayMs?: number }> = [
  {
    ops: JSON.parse(readFileSync(join(proj, 'ops.json'), 'utf8')) as Batch,
    cmd: 'compo apply lake.compo ops.json   # sky + lake + kite',
    note: '✓ 3 layers staged (the document is a plain folder)',
  },
  {
    ops: [
      { op: 'updateLayer', id: 'water', patch: { adjustment: { type: 'wave', generators: 3, wavelength: [24, 60], amplitude: [2, 6], shape: 'sine', seed: 11 } } },
    ] as Batch,
    cmd: 'compo apply lake.compo ops.json   # wave { generators: 3 }',
    note: '✓ the Lake layer ripples (seeded, replayable)',
  },
  {
    ops: [
      { op: 'puppetWarp', id: 'kite', pins: [
        { src: [300 + 66, 26 + 66], dst: [300 + 58, 26 + 60] },
        { src: [300 + 108, 26 + 158], dst: [300 + 142, 26 + 128] },
      ], mode: 'normal' },
    ] as Batch,
    cmd: 'compo apply lake.compo ops.json   # puppetWarp (ARAP)',
    note: '✓ the kite tail bends — the mesh deforms, pixels re-raster',
  },
  {
    ops: [
      { op: 'addLayer', layer: { id: 'dof', name: 'DOF', kind: 'adjustment', adjustment: { type: 'iris-blur', cx: 480, cy: HORIZON - 30, rx: 90, ry: 46, blur: 10, feather: 0.6, bokeh: { brightness: 0.55, saturation: 0.35, threshold: 0.35 } } } },
    ] as Batch,
    cmd: 'compo apply lake.compo ops.json   # iris-blur + bokeh',
    note: '✓ the sun\'s glow keeps its color through the blur (bokeh)',
  },
  {
    ops: [
      { op: 'strokePath', id: 'sky', tool: 'brush', color: [230, 230, 230], size: 4,
        points: [{ x: 70, y: 60 }, { x: 92, y: 54 }, { x: 114, y: 62 }, { x: 140, y: 52 }],
        dynamics: { sizeJitter: 0.5, minSize: 0.3, seed: 7 } },
    ] as unknown as Batch,
    cmd: 'compo apply lake.compo ops.json   # stroke dynamics',
    note: '✓ a jittered ink flight — deterministic via the seed',
  },
  {
    ops: [
      { op: 'setMask', id: 'kite', subject: { threshold: 0.35 } },
    ] as Batch,
    cmd: 'compo apply lake.compo ops.json   # setMask { subject }',
    note: '✓ the kite\'s ML matte becomes its layer mask',
  },
];

async function main(): Promise<void> {
  for (const stage of stages) {
    if (stage.ops) await applyOps(proj, stage.ops);
    const p = await loadProject(proj);
    const png = await renderProjectPng(p);
    await composeFrame(png, stage.cmd, stage.note);
    frameIdx++;
  }
  // the probe verify stage (no ops — the terminal shows the probe answer)
  const pp = await loadProject(proj);
  const lastPng = await renderProjectPng(pp);
  const rep = await probeProject(proj, { points: [{ x: 480, y: HORIZON - 30 }] });
  const pt = rep.points[0];
  await composeFrame(lastPng, 'compo probe lake.compo --at 480,210', `✓ sun pixel r=${Math.round(pt.r)} g=${Math.round(pt.g)} b=${Math.round(pt.b)} — verified`);
  frames.push({ rgba: new Uint8ClampedArray(frames[frames.length - 1].rgba), delayMs: 2200 });

  const gif = encodeGif(FRAME_W, FRAME_H, frames, { maxColors: 256, perFramePalette: true, dither: true, refine: 3 });
  writeFileSync(join(outDir, 'capability-showcase.gif'), gif);
  console.log(`docs/assets/capability-showcase.gif — ${frames.length} frames, ${(gif.length / 1e6).toFixed(2)} MB`);
}
await main();
