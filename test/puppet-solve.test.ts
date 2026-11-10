/**
 * Puppet Warp stage ② — the ARAP solver: rigid preservation, pin reach,
 * determinism, anchored components. Run: npx tsx test/puppet-solve.test.ts
 */
import { buildPuppetMesh } from '../src/paint/puppet-mesh.js';
import { PuppetSolver } from '../src/paint/puppet-solve.js';
import { createCanvas } from '@napi-rs/canvas';
import assert from 'node:assert/strict';

let passed = 0, failed = 0;
async function test(name: string, fn: () => Promise<void> | void): Promise<void> {
  try {
    await fn();
    passed++;
    console.log(`  ok  ${name}`);
  } catch (e) {
    failed++;
    console.error(`FAIL  ${name}\n      ${e instanceof Error ? e.message : String(e)}`);
  }
}

function squareCoverage(): { cov: Uint8Array; W: number; H: number } {
  const W = 100, H = 80;
  const cv = createCanvas(W, H);
  const ctx = cv.getContext('2d');
  ctx.fillStyle = '#000';
  ctx.fillRect(20, 15, 60, 50);
  const d = ctx.getImageData(0, 0, W, H).data;
  const cov = new Uint8Array(W * H);
  for (let i = 0; i < W * H; i++) cov[i] = d[i * 4 + 3] > 12 ? 255 : 0;
  return { cov, W, H };
}

await test('ARAP: translating a pin moves the region rigidly (distant vertex holds)', async () => {
  const { cov, W, H } = squareCoverage();
  const mesh = buildPuppetMesh(cov, W, H, { density: 'fewer', expansion: 2 });
  const solver = new PuppetSolver(mesh, [[30, 25]]);
  // find a vertex near the pin and a far vertex
  let near = 0, far = 0;
  let nd = Infinity, fd = 0;
  for (let i = 0; i < mesh.verts.length; i++) {
    const d = Math.hypot(mesh.verts[i][0] - 30, mesh.verts[i][1] - 25);
    if (d < nd) { nd = d; near = i; }
    if (d > fd) { fd = d; far = i; }
  }
  const v = solver.solve([[50, 25]], 'rigid', 40);
  // the near vertex follows the pin (moves by ~20 px)
  assert.ok(Math.abs(v[near][0] - mesh.verts[near][0] - 20) < 5, `near vertex moved by ~20 (${v[near][0] - mesh.verts[near][0]})`);
  // single pin + rigid mode: the whole mesh translates rigidly — far vertex moves the same as near
  const nearDx = v[near][0] - mesh.verts[near][0];
  const farDx = v[far][0] - mesh.verts[far][0];
  assert.ok(Math.abs(farDx - nearDx) < 2, `rigid: far moves same as near (${farDx.toFixed(2)} vs ${nearDx.toFixed(2)})`);
});

await test('ARAP: determinism (same inputs → same output)', async () => {
  const { cov } = squareCoverage();
  const mesh = buildPuppetMesh(cov, 100, 80, { density: 'fewer', expansion: 2 });
  const solver = new PuppetSolver(mesh, [[50, 40]]);
  const v1 = solver.solve([[70, 45]], 'normal', 20);
  const v2 = solver.solve([[70, 45]], 'normal', 20);
  for (let i = 0; i < v1.length; i++) {
    assert.ok(Math.abs(v1[i][0] - v2[i][0]) < 1e-6 && Math.abs(v1[i][1] - v2[i][1]) < 1e-6, `vertex ${i} differs`);
  }
});

await test('ARAP: rigid mode preserves edge lengths better than distort', async () => {
  const { cov } = squareCoverage();
  const mesh = buildPuppetMesh(cov, 100, 80, { density: 'fewer', expansion: 2 });
  // measure the mean edge-length change after a pin move, rigid vs distort
  const meanEdgeChange = (v: Array<[number, number]>): number => {
    let sum = 0, n = 0;
    for (const t of mesh.tris) {
      for (let k = 0; k < 3; k++) {
        const i = t[k], j = t[(k + 1) % 3];
        const before = Math.hypot(mesh.verts[i][0] - mesh.verts[j][0], mesh.verts[i][1] - mesh.verts[j][1]);
        const after = Math.hypot(v[i][0] - v[j][0], v[i][1] - v[j][1]);
        sum += Math.abs(after - before);
        n++;
      }
    }
    return sum / n;
  };
  const solver = new PuppetSolver(mesh, [[40, 30]]);
  const vr = solver.solve([[60, 30]], 'rigid', 30);
  const vd = solver.solve([[60, 30]], 'distort', 30);
  const er = meanEdgeChange(vr), ed = meanEdgeChange(vd);
  assert.ok(er <= ed + 0.5, `rigid edge change ${er.toFixed(2)} <= distort ${ed.toFixed(2)} + 0.5`);
});

await test('ARAP: two pins pull in different directions', async () => {
  const { cov } = squareCoverage();
  const mesh = buildPuppetMesh(cov, 100, 80, { density: 'fewer', expansion: 2 });
  const solver = new PuppetSolver(mesh, [[30, 25], [70, 55]]);
  const v = solver.solve([[50, 20], [60, 60]], 'normal', 40);
  assert.ok(v.length === mesh.verts.length, 'vertex count preserved');
  // both endpoints moved roughly as commanded
  let near0 = 0, near1 = 1;
  let d0 = Infinity, d1 = Infinity;
  for (let i = 0; i < mesh.verts.length; i++) {
    const d0v = Math.hypot(mesh.verts[i][0] - 30, mesh.verts[i][1] - 25);
    const d1v = Math.hypot(mesh.verts[i][0] - 70, mesh.verts[i][1] - 55);
    if (d0v < d0) { d0 = d0v; near0 = i; }
    if (d1v < d1) { d1 = d1v; near1 = i; }
  }
  assert.ok(v[near0][1] < mesh.verts[near0][1] - 1, `pin 0 pulled up (${v[near0][1]} vs ${mesh.verts[near0][1]})`);
  assert.ok(v[near1][1] > mesh.verts[near1][1] + 1, `pin 1 pulled down (${v[near1][1]} vs ${mesh.verts[near1][1]})`);
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
