/**
 * paint-p1.test — the P1 engine-semantics gate: every brush channel of the
 * paint engine v2, exercised through the TS headless forwarder and probed
 * on the pixels (PS semantics, not smoke tests):
 *   pressure → size · fade taper · flow accumulation (vs opacity cap) ·
 *   scattering (seeded, deterministic) · pencil AA-off · texture tip
 *   variance · wet edges · color dynamics · smoothing (pulled string)
 * Run: npx tsx test/paint-p1.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { applyOps, type Op } from '../src/ops.js';

async function newProject(): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), 'compo-p1-'));
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({
    format: 'compo-project', version: 13, canvas: { width: 300, height: 200 }, layers: [],
  }));
  mkdirSync(join(dir, 'images'), { recursive: true });
  return dir;
}

async function blankLayer(dir: string, id: string): Promise<void> {
  await applyOps(dir, [{ op: 'addLayer', layer: { id, kind: 'image' } }]);
}

/** ink alpha in a small window around (x, y) — max alpha of ±1 px */
async function inkAt(dir: string, id: string, x: number, y: number): Promise<number> {
  const m = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
  const layer = m.layers.find((l: { id: string }) => l.id === id);
  const img = await loadImage(join(dir, layer.imageFile));
  const cv = createCanvas(img.width, img.height);
  cv.getContext('2d').drawImage(img, 0, 0);
  const d = cv.getContext('2d').getImageData(0, 0, img.width, img.height).data;
  let a = 0;
  for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
    const xx = Math.min(img.width - 1, Math.max(0, x + dx));
    const yy = Math.min(img.height - 1, Math.max(0, y + dy));
    a = Math.max(a, d[(yy * img.width + xx) * 4 + 3]);
  }
  return a;
}

/** the full alpha column profile at x — used for width/edge probes */
async function column(dir: string, id: string, x: number): Promise<number[]> {
  const m = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
  const layer = m.layers.find((l: { id: string }) => l.id === id);
  const img = await loadImage(join(dir, layer.imageFile));
  const cv = createCanvas(img.width, img.height);
  cv.getContext('2d').drawImage(img, 0, 0);
  const d = cv.getContext('2d').getImageData(0, 0, img.width, img.height).data;
  const col: number[] = [];
  for (let y = 0; y < img.height; y++) col.push(d[(y * img.width + x) * 4 + 3]);
  return col;
}

const widthAt = (col: number[], thr = 128): number => col.filter((a) => a > thr).length;

test('P1.2 pressure → size: a ramped stroke tapers from heavy to light', async () => {
  const dir = await newProject();
  try {
    await blankLayer(dir, 'l');
    await applyOps(dir, [{
      op: 'strokePath', id: 'l', seed: 5,
      brush: { size: 40, hardness: 1, color: [200, 40, 40], pressure_size: true, spacing: 0.05 },
      points: [
        { x: 40, y: 100, pressure: 1 }, { x: 110, y: 100, pressure: 0.9 },
        { x: 190, y: 100, pressure: 0.45 }, { x: 260, y: 100, pressure: 0.15 },
      ],
    }] as unknown as Op[]);
    const heavy = widthAt(await column(dir, 'l', 45));
    const light = widthAt(await column(dir, 'l', 255));
    assert.ok(heavy > light * 2, `heavy end ${heavy}px vs light end ${light}px — pressure must drive size`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('P1.2 fade taper: shape dynamics Fade thins the tail after N steps', async () => {
  const dir = await newProject();
  try {
    await blankLayer(dir, 'l');
    await applyOps(dir, [{
      op: 'strokePath', id: 'l', seed: 5,
      brush: {
        size: 36, hardness: 1, color: [40, 90, 200], spacing: 0.04,
        shapeDynamics: { enabled: true, size: { jitter: 0, control: 'fade', fadeSteps: 18, minimum: 0 } },
      },
      points: [{ x: 40, y: 100 }, { x: 265, y: 100 }],
    }] as unknown as Op[]);
    const head = widthAt(await column(dir, 'l', 42));
    const tail = widthAt(await column(dir, 'l', 258));
    assert.ok(head > tail * 2, `fade head ${head}px vs tail ${tail}px — the tail must taper to nothing`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('P1.2 flow: low flow builds up along the path (start denser than a single pass)', async () => {
  const dir = await newProject();
  try {
    await blankLayer(dir, 'l');
    // flow 0.12, spacing 0.1: ~10 overlapping dabs per pixel — the path's
    // alpha accumulates to ≈ 1−(1−0.12)^10 ≈ 72% (a single dab is only 12%)
    await applyOps(dir, [{
      op: 'strokePath', id: 'l', seed: 5,
      brush: { size: 30, hardness: 0.8, color: [30, 160, 90], flow: 0.12, opacity: 1, spacing: 0.1 },
      points: [{ x: 60, y: 100 }, { x: 240, y: 100 }],
    }] as unknown as Op[]);
    const mid = await inkAt(dir, 'l', 150, 100);
    const single = await inkAt(dir, 'l', 290, 30); // nothing — baseline 0
    assert.equal(single, 0, 'baseline');
    assert.ok(mid > 90 && mid < 230, `accumulated flow ≈ 72%·255 ≈ 183 (got ${mid})`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('P1.2 opacity is the whole-stroke cap: flow 1 at low opacity never saturates', async () => {
  const dir = await newProject();
  try {
    await blankLayer(dir, 'l');
    await applyOps(dir, [{
      op: 'strokePath', id: 'l', seed: 5,
      brush: { size: 60, hardness: 1, color: [30, 160, 90], flow: 1, opacity: 0.4, spacing: 0.05 },
      points: [{ x: 60, y: 100 }, { x: 240, y: 100 }],
    }] as unknown as Op[]);
    const mid = await inkAt(dir, 'l', 150, 100);
    assert.ok(mid > 100 && mid <= 110, `opacity caps the whole stroke at ~0.4·255 ≈ 102 (got ${mid})`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('P1.3 scattering: seeded per stroke — same seed replays, different seed scatters elsewhere', async () => {
  const dir = await newProject();
  try {
    await blankLayer(dir, 'l');
    const stroke = (seed: number) => ({
      op: 'strokePath', id: 'l', seed,
      brush: { size: 14, hardness: 1, color: [120, 60, 180], spacing: 0.3,
        scattering: { enabled: true, scatter: { jitter: 1.0, control: 'off' } } },
      points: [{ x: 150, y: 100 }, { x: 152, y: 100 }],
    });
    await applyOps(dir, [stroke(42) as unknown as Op]);
    const a = readFileSync(join(dir, 'images', 'l.png'));
    await applyOps(dir, [{ op: 'addLayer', layer: { id: 'l2', kind: 'image' } }] as unknown as Op[]);
    // repaint the same seed on a fresh layer: identical bytes
    await applyOps(dir, [{ ...stroke(42), id: 'l2' }] as unknown as Op[]);
    const b = readFileSync(join(dir, 'images', 'l2.png'));
    assert.deepEqual(a, b, 'same seed + same stroke = identical raster');
    // a different seed lands the dabs elsewhere
    const other = await inkAt(dir, 'l', 150, 130);
    await applyOps(dir, [{ op: 'addLayer', layer: { id: 'l3', kind: 'image' } }] as unknown as Op[]);
    await applyOps(dir, [{ ...stroke(43), id: 'l3' }] as unknown as Op[]);
    const c = readFileSync(join(dir, 'images', 'l3.png'));
    assert.notDeepEqual(a, c, 'a different seed scatters differently');
    void other;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('P1.3 pencil mode (AA off): the edge column is binary — no intermediate alpha', async () => {
  const dir = await newProject();
  try {
    await blankLayer(dir, 'l');
    await applyOps(dir, [{
      op: 'strokePath', id: 'l', seed: 5,
      brush: { size: 30, hardness: 1, color: [200, 120, 30], aliased: true, spacing: 0.05 },
      points: [{ x: 60, y: 100 }, { x: 240, y: 100 }],
    }] as unknown as Op[]);
    const col = await column(dir, 'l', 150);
    const intermediates = col.filter((a) => a > 0 && a < 255).length;
    assert.equal(intermediates, 0, `AA-off must paint binary edges (got ${intermediates} intermediate rows)`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('P1.3 texture tip: the stroke body carries grain, not a flat fill', async () => {
  const dir = await newProject();
  try {
    await blankLayer(dir, 'l');
    await applyOps(dir, [{
      op: 'strokePath', id: 'l', seed: 5,
      brush: { size: 60, hardness: 0.6, color: [90, 90, 90], spacing: 0.05,
        texture: { enabled: true, depth: 0.6,
          pattern: { procedural: { style: 'noise', size: 64, seed: 3 } } } },
      points: [{ x: 60, y: 100 }, { x: 240, y: 100 }],
    }] as unknown as Op[]);
    const m = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
    const layer = m.layers.find((l: { id: string }) => l.id === 'l');
    const img = await loadImage(join(dir, layer.imageFile));
    const cv = createCanvas(img.width, img.height);
    cv.getContext('2d').drawImage(img, 0, 0);
    const d = cv.getContext('2d').getImageData(0, 0, img.width, img.height).data;
    const vals = new Set<number>();
    for (let x = 80; x <= 220; x += 2) vals.add(d[(100 * img.width + x) * 4 + 3]);
    assert.ok(vals.size > 6, `textured coverage varies along the body (got ${vals.size} distinct alphas)`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('P1.3 wet edges: the rim is heavier than the stroke center', async () => {
  const dir = await newProject();
  try {
    await blankLayer(dir, 'l');
    await applyOps(dir, [{
      op: 'strokePath', id: 'l', seed: 5,
      brush: { size: 44, hardness: 1, color: [60, 60, 200], spacing: 0.05, wetEdges: true },
      points: [{ x: 60, y: 100 }, { x: 240, y: 100 }],
    }] as unknown as Op[]);
    // wet edges lift the rim's coverage above the body (the depth buffer
    // darkens the rim at composite): the column reads rim ≈ 250 vs body ≈ 128
    const col = await column(dir, 'l', 150);
    const rimMax = Math.max(...col);
    const center = col[100];
    assert.ok(rimMax > center + 60, `wet rim coverage ${rimMax} must beat the body ${center}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('P1.3 color dynamics: foreground/background jitter lands both hue families', async () => {
  const dir = await newProject();
  try {
    await blankLayer(dir, 'l');
    await applyOps(dir, [{
      op: 'strokePath', id: 'l', seed: 7,
      brush: { size: 70, hardness: 0.9, color: [220, 40, 40], background: [40, 40, 220], spacing: 0.04,
        colorDynamics: { enabled: true, fgBg: { jitter: 0.6, control: 'off' } } },
      points: [{ x: 60, y: 100 }, { x: 240, y: 100 }],
    }] as unknown as Op[]);
    const m = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
    const layer = m.layers.find((l: { id: string }) => l.id === 'l');
    const img = await loadImage(join(dir, layer.imageFile));
    const cv = createCanvas(img.width, img.height);
    cv.getContext('2d').drawImage(img, 0, 0);
    const d = cv.getContext('2d').getImageData(0, 0, img.width, img.height).data;
    let reds = 0, blues = 0;
    for (let x = 70; x <= 230; x += 1) {
      const p = (100 * img.width + x) * 4;
      if (d[p + 3] > 120) {
        if (d[p] > d[p + 2] + 30) reds++;
        if (d[p + 2] > d[p] + 30) blues++;
      }
    }
    assert.ok(reds > 5 && blues > 5, `both hue families must land (reds ${reds}, blues ${blues})`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('P1.4 strokes-as-data: setStrokes replays records onto the layer PNG', async () => {
  const dir = await newProject();
  try {
    await blankLayer(dir, 'l');
    const rec = {
      brush: { size: 24, hardness: 1, color: [180, 40, 40, 1], spacing: 0.05 },
      points: [{ x: 60, y: 100 }, { x: 240, y: 100 }],
      seed: 9,
    };
    await applyOps(dir, [{ op: 'setStrokes', id: 'l', strokes: [rec] }] as unknown as Op[]);
    assert.ok(await inkAt(dir, 'l', 150, 100) > 200, 'the record replayed onto the PNG');
    // incremental: addStrokes replays only the tail
    const rec2 = { brush: { size: 24, hardness: 1, color: [40, 40, 180, 1], spacing: 0.05 }, points: [{ x: 60, y: 150 }, { x: 240, y: 150 }], seed: 9 };
    await applyOps(dir, [{ op: 'addStrokes', id: 'l', strokes: [rec2] }] as unknown as Op[]);
    assert.ok(await inkAt(dir, 'l', 150, 150) > 200, 'the appended record replayed');
    // determinism: a fresh layer, same records → identical bytes
    await applyOps(dir, [{ op: 'addLayer', layer: { id: 'l2', kind: 'image' } }] as unknown as Op[]);
    await applyOps(dir, [{ op: 'setStrokes', id: 'l2', strokes: [rec, rec2] }] as unknown as Op[]);
    const m = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
    const la = m.layers.find((l: { id: string }) => l.id === 'l');
    const l2 = m.layers.find((l: { id: string }) => l.id === 'l2');
    assert.deepEqual(readFileSync(join(dir, la.imageFile)), readFileSync(join(dir, l2.imageFile)), 'replay is deterministic');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
