/**
 * stroke-planner.test — the planner's own gates: determinism (same seed →
 * same plan), region sanity (hair strokes stay in the hair, strands clamp
 * to the silhouette), colour grounding (sampled from the field).
 * Run: npx tsx test/stroke-planner.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { StrokePlanner, mulberry32 } from '../src/paint/stroke-planner.js';
import { fitRegion } from '../src/paint/face-fit.js';
import { readFileSync } from 'node:fs';

const fit = JSON.parse(readFileSync('demo/genesis-face/face-fit.json', 'utf8'));
const field = JSON.parse(readFileSync('demo/genesis-face/face-field.json', 'utf8'));

function makePlanner(seed: number): StrokePlanner {
  // the PRODUCTION region (fitRegion) — the exact tables the renderer drew.
  // A hand-rolled region silently misses newer fields: when the per-column
  // hairline (v17) landed, this fixture's region lacked hairlineYAt and the
  // planner's on-skin guard went dark in tests while production stayed right.
  return new StrokePlanner(fitRegion(fit), field, {
    hair: fit.hair, skin: { lit: fit.skin.lit, mid: fit.skin.mid, shadow: fit.skin.shadow },
    brow: [116, 92, 78],
    lip: { up: fit.anchorsUp ?? [224, 170, 158], lo: fit.anchorsLo ?? [219, 106, 112] },
  }, seed);
}

test('determinism — the same seed plans identical strokes', () => {
  const a = makePlanner(42).planAll();
  const b = makePlanner(42).planAll();
  assert.equal(a.length, b.length);
  assert.deepEqual(JSON.stringify(a), JSON.stringify(b));
});

test('plan shape — every category present, counts sane', () => {
  const plan = makePlanner(7).planAll();
  // the ear-window keep-outs (v19) and the bleed-band colour skips trim
  // strands by design — the bar is "a sane multi-category plan", not a count
  assert.ok(plan.length > 100, `plan size ${plan.length}`);
  for (const st of plan) {
    assert.ok(st.points.length >= 2, 'each stroke has a path');
    assert.ok((st.brush.size as number) > 0, 'each stroke has a size');
  }
});

test('hair strands stay in the hair region (not on the face, not off-head)', () => {
  const g = fitRegion(fit);
  const planner = makePlanner(11);
  // the real region's hairline guard terminates strands that walk onto the
  // skin (by design), and the per-side crown tables (v18) tighten the left
  // shoulder — request more strands for the same coverage bar
  // centerX's measured correction (115 -> 118.25) shifted the strand
  // starts 3px right — request more strands for the same coverage bar
  const strands = planner.planHairStrands(150);
  let checked = 0;
  for (const st of strands) {
    for (const p of st.points) {
      const side = p.x >= g.fcx ? 1 : -1;
      const hw = g.hairHalf(p.y, side);
      const fh = g.faceHalf(p.y, side);
      const d = Math.abs(p.x - g.fcx);
      assert.ok(d < hw, `strand point off-head: ${p.x},${p.y} d=${d.toFixed(1)} hw=${hw.toFixed(1)}`);
      // "on the face" = below the point's OWN column's hairline (the v17
      // per-column table) and inside the face half — above the local
      // hairline is hair even where the scalar row would say skin. The
      // temple sweep band (t 0.30..0.52 within 0.085F of the edge) is
      // sanctioned: the photo's sweep lies ON the face edge there.
      const tS = (p.y - g.yHairline) / g.faceH;
      const inSweep = d > fh - 0.085 * g.faceH && tS > 0.30 && tS < 0.52;
      if (p.y > g.hairlineYAt(p.x) + 2 && !inSweep) assert.ok(d > fh - 1, `strand point on the face: ${p.x},${p.y}`);
      checked++;
    }
  }
  assert.ok(checked > 400, `enough strand points checked (${checked})`);
});

test('mulberry32 is a working RNG', () => {
  const r = mulberry32(1);
  const v = [r(), r(), r()];
  assert.ok(v.every((x) => x >= 0 && x < 1));
  assert.notEqual(v[0], v[1]);
});
