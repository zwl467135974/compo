/**
 * Brush benchmark — the M2 acceptance gate, mirroring the source project's
 * methodology: 4000×4000 document, 800px brush, 0% hardness, 100% opacity,
 * two strokes of 120 pointer updates at 40 document px each. Reports
 * median/p95 pointer update and mouse-up commit. Run: npx tsx scripts/bench-brush.ts
 */
import { RasterStore, TILE, tileKey } from '../src/paint/tiles.js';
import { Stroke } from '../src/paint/stroke.js';

const DOC = 4000;
const BRUSH = 800;
const UPDATES = 120;
const STEP = 40;

function percentiles(times: number[]): { median: number; p95: number } {
  const s = [...times].sort((a, b) => a - b);
  return {
    median: s[Math.floor(s.length / 2)],
    p95: s[Math.floor(s.length * 0.95)],
  };
}

function runStroke(x0: number, y0: number, dx: number, dy: number, paint: boolean): { updates: number[]; commitMs: number } {
  const store = new RasterStore(DOC, DOC);
  if (paint) {
    // opaque layer: fill every tile with solid gray
    for (let ty = 0; ty * TILE < DOC; ty++) {
      for (let tx = 0; tx * TILE < DOC; tx++) {
        const t = store.tile(tx, ty);
        for (let i = 0; i < t.length; i += 4) {
          t[i] = 128; t[i + 1] = 128; t[i + 2] = 128; t[i + 3] = 255;
        }
      }
    }
  }
  const stroke = new Stroke(store, { opacity: 1, eraser: false, color: [255, 0, 0], selection: null }, { diameter: BRUSH, hardness: 0 });
  
  const updates: number[] = [];
  stroke.lineTo(x0, y0);
  let x = x0, y = y0;
  for (let i = 0; i < UPDATES; i++) {
    x += dx;
    y += dy;
    const t0 = performance.now();
    const stale = stroke.lineTo(x, y);
    const sub = stroke.lastSegmentBounds ?? undefined;
    for (const key of stale) {
      const [tx, ty] = key.split(',').map(Number);
      stroke.renderTile(tx, ty, sub);
    }
    updates.push(performance.now() - t0);
  }
  const t0 = performance.now();
  stroke.commit();
  const commitMs = performance.now() - t0;
  return { updates, commitMs };
}

// diagonal strokes: 40px path length per update (√(28²+28²) ≈ 39.6), kept
// inside the canvas like the source project's benchmark
const blank1 = runStroke(600, 600, 28, 28, false);
const blank2 = runStroke(600, 3400, 28, -28, false);
const opaque = runStroke(600, 2000, 28, 28, true);

const all = [...blank1.updates, ...blank2.updates];
const blankP = percentiles(all);
const opaqueP = percentiles(opaque.updates);
const commitP = percentiles([blank1.commitMs, blank2.commitMs]);

console.log(JSON.stringify({
  scenario: `${DOC}×${DOC} doc, ${BRUSH}px brush, 0% hardness, ${UPDATES} updates × ${STEP}px`,
  blankLayer: { ...blankP, commit: +commitP.median.toFixed(2) },
  opaqueLayer: { median: +opaqueP.median.toFixed(2), p95: +opaqueP.p95.toFixed(2) },
  budget: { updateMedianMs: 5, mouseUpMs: 15 },
  pass: blankP.median <= 5 && commitP.median <= 15,
}, null, 2));
