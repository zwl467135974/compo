/**
 * Task acceptance gameui-001 — 游戏UI (9-slice frame + HUD, probe-based).
 * Run: npx tsx scripts/task-accept-gameui001.ts cases/task-corpus/gameui-001
 */
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createCanvas, loadImage } from '@napi-rs/canvas';

const dir = resolve(process.argv[2] ?? 'cases/task-corpus/gameui-001');
const results: Array<[string, boolean, string]> = [];
const check = (name: string, ok: boolean, detail: string): void => { results.push([name, ok, detail]); };

const load = async (p: string) => {
  const img = await loadImage(readFileSync(p));
  const c = createCanvas(img.width, img.height).getContext('2d');
  c.drawImage(img, 0, 0);
  return c.getImageData(0, 0, img.width, img.height);
};

const src = await load(join(dir, 'materials/frame-9slice.png'));
const C = 24;

// 1. the frame exists at 300×200
const fPath = join(dir, 'frame-300x200.png');
if (!existsSync(fPath)) {
  console.error(`no frame: ${fPath}`);
  process.exit(2);
}
const frame = await load(fPath);
check('frame dims 300×200', frame.width === 300 && frame.height === 200, `${frame.width}×${frame.height}`);

// 2. corners intact — each assembled 24×24 corner matches the source corner
// (the rivet positions byte-close: max channel delta ≤ 2)
const corners: Array<[string, number, number, number, number]> = [['tl', 0, 0, 0, 0], ['tr', 276, 0, 72, 0], ['bl', 0, 176, 0, 72], ['br', 276, 176, 72, 72]];
for (const [name, x0, y0, sx0, sy0] of corners) {
  let maxd = 0;
  for (let y = 0; y < C; y++) for (let x = 0; x < C; x++) {
    const a = ((y0 + y) * frame.width + x0 + x) * 4;
    const b = ((sy0 + y) * src.width + sx0 + x) * 4;
    // the transparent pixels' RGB is undefined — skip where both alphas are 0
    if (frame.data[a + 3] === 0 && src.data[b + 3] === 0) continue;
    for (let ch = 0; ch < 4; ch++) maxd = Math.max(maxd, Math.abs(frame.data[a + ch] - src.data[b + ch]));
  }
  check(`corner ${name} intact (maxΔ≤2)`, maxd <= 2, `maxΔ ${maxd}`);
}

// 3. the edge stretch — the top edge's middle columns match the source
// top-middle stretched (the middle row of the source tm piece, sampled
// across the assembled 252-wide middle)
let maxd = 0;
for (let x = 24; x < 276; x++) {
  const sx = 24 + Math.round(((x - 24) / 252) * 47); // the source tm spans 24..71 (48 wide)
  for (const y of [2, 12, 22]) {
    const a = (y * frame.width + x) * 4;
    const b = (y * src.width + sx) * 4;
    for (let ch = 0; ch < 4; ch++) maxd = Math.max(maxd, Math.abs(frame.data[a + ch] - src.data[b + ch]));
  }
}
check('top edge stretched matches source (maxΔ≤10)', maxd <= 10, `maxΔ ${maxd}`);

// 4. the HUD: the dims + the fill green on the left + the track dark on the right
const hudPath = join(dir, 'hud.png');
if (!existsSync(hudPath)) {
  console.error(`no hud: ${hudPath}`);
  process.exit(2);
}
const hud = await load(hudPath);
check('hud dims 240×36', hud.width === 240 && hud.height === 36, `${hud.width}×${hud.height}`);
// structural — the napi ImageData lacks the DOM lib's colorSpace field
const meanAt = (im: { data: Uint8ClampedArray; width: number; height: number }, x0: number, y0: number, x1: number, y1: number): [number, number, number] => {
  let r = 0, g = 0, b = 0, n = 0;
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
    const i = (y * im.width + x) * 4;
    r += im.data[i]; g += im.data[i + 1]; b += im.data[i + 2]; n++;
  }
  return [r / n, g / n, b / n];
};
const fillRegion = meanAt(hud, 10, 8, 150, 28);
check('hud fill green (left)', fillRegion[1] > 150 && fillRegion[1] > fillRegion[0] + 40, fillRegion.map((v) => v.toFixed(0)).join(','));
const trackRegion = meanAt(hud, 200, 8, 236, 28);
check('hud track dark (right)', lum(trackRegion) < 60, trackRegion.map((v) => v.toFixed(0)).join(','));
function lum(v: [number, number, number]): number { return 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2]; }

let pass = 0;
for (const [name, ok, detail] of results) {
  if (ok) pass++;
  console.log(`${ok ? '  ok' : 'FAIL'}  ${name}  ${ok ? '' : '(' + detail + ')'}`);
}
console.log(`\nVERDICT ${pass === results.length ? 'PASS' : 'FAIL'} ${pass}/${results.length}`);
process.exit(pass === results.length ? 0 : 1);
