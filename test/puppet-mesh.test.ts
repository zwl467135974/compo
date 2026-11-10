/**
 * Puppet Warp stage ① — the mesh: outline following, component separation,
 * density scaling, vertex band order. The structure gates for the ARAP
 * solver (stage ②). Run: npx tsx test/puppet-mesh.test.ts
 */
import { createCanvas } from '@napi-rs/canvas';
import { buildPuppetMesh } from '../src/paint/puppet-mesh.js';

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
import assert from 'node:assert/strict';
function assert2(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}

/** a coverage mask from a canvas draw callback */
function coverage(W: number, H: number, draw: (ctx: CanvasRenderingContext2D) => void): Uint8Array {
  const cv = createCanvas(W, H);
  const ctx = cv.getContext('2d');
  draw(ctx as never);
  const d = ctx.getImageData(0, 0, W, H).data;
  const out = new Uint8Array(W * H);
  for (let i = 0; i < W * H; i++) out[i] = d[i * 4 + 3] > 12 ? 255 : 0;
  return out;
}

/** mesh sanity: every triangle positively oriented, indices in range, the
 *  verts used by tris, and tris share edges consistently (each edge at most
 *  twice, manifold-ish for our purposes) */
function meshSane(mesh: { verts: Array<[number, number]>; tris: Array<[number, number, number]> }): void {
  for (const t of mesh.tris) {
    for (const v of t) assert(v >= 0 && v < mesh.verts.length, `tri vertex ${v} out of range`);
    const [a, b, c] = t.map((v) => mesh.verts[v]);
    const area = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    assert(area > 1e-9, `triangle not positively oriented (area ${area})`);
  }
  const edgeCount = new Map<string, number>();
  for (const t of mesh.tris) {
    for (let k = 0; k < 3; k++) {
      const key = `${Math.min(t[k], t[(k + 1) % 3])},${Math.max(t[k], t[(k + 1) % 3])}`;
      edgeCount.set(key, (edgeCount.get(key) ?? 0) + 1);
    }
  }
  for (const [e, n] of edgeCount) assert(n <= 2, `edge ${e} shared by ${n} triangles`);
  const used = new Set(mesh.tris.flat());
  assert(used.size === mesh.verts.length, 'every vertex is used by a triangle');
}

await test('mesh: a solid block yields a filled grid that follows the outline', async () => {
  const W = 100, H = 80;
  const cov = coverage(W, H, (ctx) => {
    ctx.fillStyle = '#000';
    ctx.fillRect(20, 15, 60, 50);
  });
  const mesh = buildPuppetMesh(cov, W, H, { density: 'normal', expansion: 2 });
  meshSane(mesh);
  assert.ok(mesh.verts.length > 20, `a real mesh (${mesh.verts.length} verts)`);
  // the verts stay inside the expanded region (20,15)-(80,65) + expansion
  for (const [x, y] of mesh.verts) {
    assert.ok(x >= 16 && x <= 84 && y >= 11 && y <= 69, `vertex (${x.toFixed(1)},${y.toFixed(1)}) outside the expanded region`);
  }
  // the mesh area approximates the block's area (within 15%)
  let area = 0;
  for (const t of mesh.tris) {
    const [a, b, c] = t.map((v) => mesh.verts[v]);
    area += Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) / 2;
  }
  assert.ok(Math.abs(area - 60 * 50) / (60 * 50) < 0.15, `mesh area ${area.toFixed(0)} vs block 3000`);
});

await test('mesh: two disjoint blobs produce two components', async () => {
  const W = 120, H = 60;
  const cov = coverage(W, H, (ctx) => {
    ctx.fillStyle = '#000';
    ctx.fillRect(10, 20, 30, 20);
    ctx.fillRect(80, 20, 30, 20);
  });
  const mesh = buildPuppetMesh(cov, W, H, { density: 'normal', expansion: 2 });
  meshSane(mesh);
  // no triangle bridges the gap (x 40..80)
  for (const t of mesh.tris) {
    for (const v of t) {
      const [x] = mesh.verts[v];
      assert.ok(x < 45 || x > 75, `vertex at ${x.toFixed(1)} bridges the gap`);
    }
  }
  assert.ok(mesh.verts.length > 20, `both components meshed (${mesh.verts.length} verts)`);
});

await test('mesh: density scales the vertex count; the empty mask gives an empty mesh', async () => {
  const W = 120, H = 90;
  const cov = coverage(W, H, (ctx) => {
    ctx.fillStyle = '#000';
    ctx.beginPath();
    ctx.ellipse(60, 45, 45, 32, 0, 0, Math.PI * 2);
    ctx.fill();
  });
  const few = buildPuppetMesh(cov, W, H, { density: 'fewer', expansion: 2 });
  const more = buildPuppetMesh(cov, W, H, { density: 'more', expansion: 2 });
  meshSane(few);
  meshSane(more);
  assert.ok(more.verts.length > few.verts.length * 1.3, `density scales verts (${few.verts.length} → ${more.verts.length})`);
  const none = buildPuppetMesh(new Uint8Array(W * H), W, H, {});
  assert(none.verts.length === 0, 'empty coverage: no mesh');
});


console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
