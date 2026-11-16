/**
 * paint-p0.test — the P0 field-blocker gates (field-knight-paint F1–F3,
 * docs/field-knight-paint.md). Each finding's fix is probed on the pixels,
 * not on the spec:
 *   P0.1 a blank paint layer is a first-class addLayer citizen (no
 *        filesystem writes by the caller, ink lands on it afterwards)
 *   P0.2 v13 `brush` specs forward to the native engine headless —
 *        pixels byte-identical to the native `apply` path, record mirrors
 *        into layer.strokes, and the no-engine error carries the build
 *        one-liner
 *   P0.3 paintProcedural defaults to alpha 'preserve' — grain lands only
 *        inside the subject; 'overwrite' keeps the whole-rect behavior
 * Run: npx tsx test/paint-p0.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { applyOps, type Op } from '../src/ops.js';
import { loadProject } from '../src/loader.js';
import { renderProjectPng } from '../src/render.js';

async function newProject(): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), 'compo-p0-'));
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({
    format: 'compo-project', version: 10, canvas: { width: 200, height: 120 }, layers: [],
  }));
  mkdirSync(join(dir, 'images'), { recursive: true });
  return dir;
}

/** an opaque rounded subject on a transparent canvas — the "armor plate" */
async function writeSubject(dir: string, name: string): Promise<string> {
  const cv = createCanvas(200, 120);
  const x = cv.getContext('2d');
  x.fillStyle = '#6a7080';
  x.beginPath();
  x.roundRect(30, 20, 140, 80, 18);
  x.fill();
  const p = join(dir, name);
  writeFileSync(p, cv.toBuffer('image/png'));
  return p;
}

test('P0.1 — addLayer with no imageSource materializes a blank paint layer', async () => {
  const dir = await newProject();
  try {
    // the caller writes nothing — no imageSource, no hand-rolled PNGs
    await applyOps(dir, [{ op: 'addLayer', layer: { id: 'paint', kind: 'image', name: 'paint' } }]);
    const m = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
    const layer = m.layers.find((l: { id: string }) => l.id === 'paint');
    assert.ok(layer.imageFile?.startsWith('images/'), 'blank layer got an imageFile');
    assert.ok(existsSync(join(dir, layer.imageFile)), 'the raster materialized');
    const img = await loadImage(join(dir, layer.imageFile));
    assert.equal(img.width, 200);
    const cv = createCanvas(200, 120);
    cv.getContext('2d').drawImage(img, 0, 0);
    const d = cv.getContext('2d').getImageData(0, 0, 200, 120).data;
    assert.equal(d[3], 0, 'fully transparent');
    // ink lands on it with a plain legacy stroke — no filesystem prep
    await applyOps(dir, [{ op: 'strokePath', id: 'paint', tool: 'brush', size: 12, color: [200, 60, 60], points: [{ x: 40, y: 60 }, { x: 160, y: 60 }] }]);
    const img2 = await loadImage(join(dir, layer.imageFile));
    const cv2 = createCanvas(200, 120);
    cv2.getContext('2d').drawImage(img2, 0, 0);
    const d2 = cv2.getContext('2d').getImageData(0, 0, 200, 120).data;
    assert.equal(d2[(60 * 200 + 100) * 4 + 3] > 200, true, 'stroke ink present on the blank layer');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('P0.2 — v13 brush specs forward headless: pixels match the native apply path byte-for-byte', async () => {
  const dirA = await newProject();
  const dirB = await newProject();
  try {
    const subject = await writeSubject(dirA, 'base.png');
    const op = {
      op: 'strokePath', id: 'plate', target: 'pixels',
      brush: { size: 10, hardness: 0.9, spacing: 0.08, color: [235, 205, 120], flow: 0.85, pressure_size: true },
      points: [
        { x: 50, y: 40, pressure: 1 }, { x: 90, y: 44, pressure: 0.6 },
        { x: 130, y: 40, pressure: 1 }, { x: 158, y: 52, pressure: 0.7 },
      ],
      seed: 7,
    };
    await applyOps(dirA, [
      { op: 'addLayer', layer: { id: 'plate', kind: 'image' }, imageSource: subject },
    ]);
    await applyOps(dirA, [op as never]);
    // the twin project runs the SAME op through the native apply path
    writeFileSync(join(dirB, 'manifest.json'), readFileSync(join(dirA, 'manifest.json'), 'utf8'));
    mkdirSync(join(dirB, 'images'), { recursive: true });
    writeFileSync(join(dirB, 'images', 'base.png'), readFileSync(subject));
    // normalize: applyOps staged the image under images/plate.png — mirror the name
    const mA = JSON.parse(readFileSync(join(dirA, 'manifest.json'), 'utf8'));
    const la = mA.layers.find((l: { id: string }) => l.id === 'plate');
    writeFileSync(join(dirB, 'manifest.json'), JSON.stringify({
      format: 'compo-project', version: 10, canvas: { width: 200, height: 120 },
      layers: [{ id: 'plate', kind: 'image', imageFile: la.imageFile }],
    }));
    writeFileSync(join(dirB, 'images', la.imageFile.slice(7)), readFileSync(subject));
    rmSync(join(dirB, 'images', 'base.png'));
    const opsPath = join(dirB, 'ops.json');
    writeFileSync(opsPath, JSON.stringify([op]));
    const { spawnSync } = await import('node:child_process');
    const engine = resolve('engine-rs', 'target', 'release', process.platform === 'win32' ? 'compo-rs.exe' : 'compo-rs');
    const res = spawnSync(engine, ['apply', dirB, opsPath], { encoding: 'utf8' });
    assert.equal(res.status, 0, `native apply failed: ${res.stderr}`);
    // byte-identical rasterizations — the forwarder runs the ONE shared core
    const a = readFileSync(join(dirA, la.imageFile));
    const b = readFileSync(join(dirB, la.imageFile));
    assert.deepEqual(a, b, 'forwarded pixels == native apply pixels');
    // ink really landed (a hard pixel probe on the path midpoint)
    const img = await loadImage(join(dirA, la.imageFile));
    const cv = createCanvas(200, 120);
    cv.getContext('2d').drawImage(img, 0, 0);
    const d = cv.getContext('2d').getImageData(0, 0, 200, 120).data;
    assert.equal(d[(44 * 200 + 90) * 4 + 3] > 100, true, 'stroke ink present');
  } finally {
    rmSync(dirA, { recursive: true, force: true });
    rmSync(dirB, { recursive: true, force: true });
  }
});

test('P0.2 — record:true mirrors the native stroke record into layer.strokes (v13)', async () => {
  const dir = await newProject();
  try {
    await applyOps(dir, [{ op: 'addLayer', layer: { id: 'p', kind: 'image' } }]);
    await applyOps(dir, [{
      op: 'strokePath', id: 'p', record: true, seed: 3,
      brush: { size: 16, hardness: 1, color: [40, 90, 200] } as unknown as Record<string, unknown>,
      points: [{ x: 30, y: 60 }, { x: 170, y: 60 }],
    }]);
    const m = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
    assert.equal(m.version, 13, 'version bumped to 13');
    const layer = m.layers.find((l: { id: string }) => l.id === 'p');
    assert.equal(layer.strokes.length, 1, 'the stroke record landed');
    assert.ok(layer.strokes[0].brush, 'record carries the brush spec');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('P0.2 — without the native engine the error carries the build one-liner', async () => {
  const dir = await newProject();
  try {
    await applyOps(dir, [{ op: 'addLayer', layer: { id: 'p', kind: 'image' } }]);
    const prev = process.env.COMPO_NATIVE_ENGINE;
    process.env.COMPO_NATIVE_ENGINE = 'Z:/no-such-engine/compo-rs';
    try {
      await assert.rejects(
        () => applyOps(dir, [{
          op: 'strokePath', id: 'p',
          brush: { size: 10, color: [0, 0, 0] }, points: [{ x: 1, y: 1 }, { x: 9, y: 9 }],
        }]),
        /cargo build --release/,
      );
    } finally {
      if (prev === undefined) delete process.env.COMPO_NATIVE_ENGINE;
      else process.env.COMPO_NATIVE_ENGINE = prev;
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('P0.3 — paintProcedural preserves the subject alpha; overwrite keeps the rect', async () => {
  const dir = await newProject();
  try {
    const subject = await writeSubject(dir, 'plate.png');
    await applyOps(dir, [
      { op: 'addLayer', layer: { id: 'plate', kind: 'image' }, imageSource: subject },
    ]);
    // default = preserve: full-canvas grain lands ONLY inside the plate
    await applyOps(dir, [{ op: 'paintProcedural', id: 'plate', kind: 'grain', seed: 9 }]);
    const img = await loadImage(join(dir, 'images', 'plate.png'));
    const cv = createCanvas(200, 120);
    cv.getContext('2d').drawImage(img, 0, 0);
    const d = cv.getContext('2d').getImageData(0, 0, 200, 120).data;
    assert.equal(d[(8 * 200 + 8) * 4 + 3], 0, 'background stayed transparent');
    assert.equal(d[(108 * 200 + 190) * 4 + 3], 0, 'far corner stayed transparent');
    assert.equal(d[(60 * 200 + 100) * 4 + 3], 255, 'plate interior kept full alpha');
    // overwrite: the same op covers the whole rect
    await applyOps(dir, [{ op: 'paintProcedural', id: 'plate', kind: 'grain', seed: 9, alpha: 'overwrite' }]);
    const img2 = await loadImage(join(dir, 'images', 'plate.png'));
    const cv2 = createCanvas(200, 120);
    cv2.getContext('2d').drawImage(img2, 0, 0);
    const d2 = cv2.getContext('2d').getImageData(0, 0, 200, 120).data;
    assert.equal(d2[(8 * 200 + 8) * 4 + 3] > 0, true, 'overwrite paints the whole rect');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('P0 acceptance — a knight-style batch replays headless and renders', async () => {
  const dir = await newProject();
  try {
    const subject = await writeSubject(dir, 'plate.png');
    const ops: Op[] = [
      { op: 'addLayer', layer: { id: 'base', kind: 'image' }, imageSource: subject },
      // the blank paint layer — no filesystem writes by the caller (F1)
      { op: 'addLayer', layer: { id: 'detail', kind: 'image' } },
      // a v13 seam stroke with pressure dynamics + record (F2)
      { op: 'strokePath', id: 'detail', record: true, seed: 11,
        brush: { size: 6, hardness: 0.8, spacing: 0.06, color: [30, 34, 44], flow: 0.9, pressure_size: true },
        points: [{ x: 30, y: 60, pressure: 1 }, { x: 100, y: 60, pressure: 0.8 }, { x: 170, y: 60, pressure: 1 }] },
      // rivets: a dotted v2 stroke (scatter off, wide spacing)
      { op: 'strokePath', id: 'detail', brush: { size: 4, hardness: 1, spacing: 0.5, color: [20, 22, 30] },
        points: [{ x: 40, y: 32 }, { x: 160, y: 32 }] },
      // grain through the default alpha preserve (F3)
      { op: 'paintProcedural', id: 'base', kind: 'grain', seed: 4 },
    ];
    await applyOps(dir, ops);
    // the whole render walks — the strokes are in the composite
    const out = await renderProjectPng(loadProject(dir));
    assert.ok(out.length > 1000, 'render shipped');
    const m = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
    assert.equal(m.version, 13);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
