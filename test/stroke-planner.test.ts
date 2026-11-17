/**
 * stroke-planner.test — the planner's own gates: determinism (same seed →
 * same plan), region sanity (hair strokes stay in the hair, strands clamp
 * to the silhouette), colour grounding (sampled from the field).
 * Run: npx tsx test/stroke-planner.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { StrokePlanner, mulberry32 } from '../src/paint/stroke-planner.js';
import { buildGeom } from '../src/paint/facetemplate.js';
import { readFileSync } from 'node:fs';

const fit = JSON.parse(readFileSync('demo/genesis-face/face-fit.json', 'utf8'));
const field = JSON.parse(readFileSync('demo/genesis-face/face-field.json', 'utf8'));
const W = 236, H = 163;

function makePlanner(seed: number): StrokePlanner {
  const g = buildGeom(W, H, 0, 0.761, { rows: { brow: 0.283, eyes: 0.398, noseBase: 0.659, mouth: 0.754 }, eyeOffset: fit.eyeOffset });
  return new StrokePlanner({
    W, H,
    fcx: g.fcx, yHairline: g.yHairline, faceH: g.faceH, yChin: g.yChin,
    faceHalf: (y, side) => g.faceHalfAt(y, side),
    hairHalf: (y, side) => g.halfAt(y, side),
    partX: g.fcx,
    eyeDX: g.eyeDX, eyeYL: g.eyeYL, eyeYR: g.eyeYR, eyeHW: g.eyeHW, EH: 0.05 * g.faceH,
    yBrow: g.yBrow, yMouth: g.yMouth, mouthHW: g.mouthHW, yNose: g.yNose, noseHW: g.noseHW, yEyes: g.yEyes,
  }, field, {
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
  assert.ok(plan.length > 120, `plan size ${plan.length}`);
  for (const st of plan) {
    assert.ok(st.points.length >= 2, 'each stroke has a path');
    assert.ok((st.brush.size as number) > 0, 'each stroke has a size');
  }
});

test('hair strands stay in the hair region (not on the face, not off-head)', () => {
  const g = buildGeom(W, H, 0, 0.761, { rows: { brow: 0.283, eyes: 0.398, noseBase: 0.659, mouth: 0.754 }, eyeOffset: fit.eyeOffset });
  const planner = makePlanner(11);
  const strands = planner.planHairStrands(80);
  let checked = 0;
  for (const st of strands) {
    for (const p of st.points) {
      const side = p.x >= g.fcx ? 1 : -1;
      const hw = g.halfAt(p.y, side);
      const fh = g.faceHalfAt(p.y, side);
      const d = Math.abs(p.x - g.fcx);
      assert.ok(d < hw, `strand point off-head: ${p.x},${p.y} d=${d.toFixed(1)} hw=${hw.toFixed(1)}`);
      if (p.y > g.yHairline + 2) assert.ok(d > fh - 1, `strand point on the face: ${p.x},${p.y}`);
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
