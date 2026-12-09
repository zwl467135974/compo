/**
 * paint-engine.test — the T11 TS wrapper over the wasm shell: loads the
 * engine (bytes path — no server needed in tests), opens a session, paints
 * the pressure-ramp stroke, and verifies (a) the damage rect comes back
 * sane, (b) the pressure→width probe holds through the wrapper, (c) the
 * bytes view is refreshed after the call, (d) free() closes the session.
 * Run: npx tsx test/paint-engine.test.ts
 */
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { loadPaintEngineFromBytes } from '../editor/src/paint-engine.js';

const candidates = [
  join(process.cwd(), 'engine-rs', 'target', 'wasm32-unknown-unknown', 'release', 'compo_paint_wasm.wasm'),
];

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
function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}

const wasmPath = candidates.find((c) => existsSync(c));

await test('the built wasm artifact exists (cargo build made it)', () => {
  assert(wasmPath, `compo_paint_wasm.wasm not found — run cargo build --release --target wasm32-unknown-unknown --lib in engine-rs/`);
});

const W = 200, H = 100;
const engine = wasmPath ? await loadPaintEngineFromBytes(readFileSync(wasmPath!) as unknown as Uint8Array) : undefined;

await test('the ABI version exposes', () => {
  assert(engine && engine.abiVersion >= 1, `abi ${engine?.abiVersion}`);
});

await test('a session paints the pressure ramp and refreshes the bytes view', async () => {
  const session = engine!.session(new Uint8Array(W * H * 4), W, H);
  const damage = session.stroke({
    brush: { size: 30, hardness: 1, spacing: 0.02, pressureSize: true },
    points: [ { x: 20, y: 50, pressure: 0.15 }, { x: 180, y: 50, pressure: 1.0 } ],
    seed: 5,
  });
  assert(damage.x1 > damage.x0 && damage.y1 > damage.y0, `damage rect sane: ${JSON.stringify(damage)}`);
  const widthAt = (x: number): number => {
    let top = -1, bottom = -1;
    for (let y = 0; y < H; y++) {
      if (session.bytes[(y * W + x) * 4 + 3] > 40) {
        if (top < 0) top = y;
        bottom = y;
      }
    }
    return top < 0 ? 0 : bottom - top + 1;
  };
  const start = widthAt(30), end = widthAt(170);
  assert(end > start + 4, `pressure widens the ink: start ${start} end ${end}`);
  assert(session.bytes[(50 * W + 25) * 4 + 3] > 200, 'the stroke painted');
  session.free();
});

await test('strokes throw on a freed session (no silent no-op)', async () => {
  const session = engine!.session(new Uint8Array(W * H * 4), W, H);
  session.free();
  let threw = false;
  try {
    session.stroke({ brush: { size: 10 }, points: [{ x: 5, y: 5 }] });
  } catch {
    threw = true;
  }
  assert(threw, 'freed session must throw');
});

await test('a stroke under a selection lands inside it only — the context entry and the op field are one answer', async () => {
  const { encodeSelection } = await import('../src/paint/stroke-context.js');
  const brush = { size: 20, hardness: 1, spacing: 0.02, seed: 5 };
  const points = [{ x: 10, y: 50 }, { x: 190, y: 50 }];
  const left = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < 50; x++) left[y * W + x] = 255;
  const alpha = (s: { bytes: Uint8Array }, x: number): number => s.bytes[(50 * W + x) * 4 + 3];
  // the context entry: the plane as bytes
  const a = engine!.session(new Uint8Array(W * H * 4), W, H);
  a.stroke({ brush, points, seed: 5 }, { selection: left });
  // the op field: the plane as a record carries it
  const b = engine!.session(new Uint8Array(W * H * 4), W, H);
  b.stroke({ brush, points, seed: 5, selection: encodeSelection(left, W, H) });
  // without a context the stroke crosses the whole width
  const c = engine!.session(new Uint8Array(W * H * 4), W, H);
  c.stroke({ brush, points, seed: 5 });
  assert(alpha(a, 25) > 200 && alpha(a, 100) === 0, `the context entry gates the ink (alpha ${alpha(a, 25)} / ${alpha(a, 100)})`);
  assert(Buffer.from(a.bytes).equals(Buffer.from(b.bytes)), 'the op field and the context entry paint the same bytes');
  assert(alpha(c, 100) > 200, 'without a context the stroke is not clipped');
  a.free(); b.free(); c.free();
});

await test('a live stroke takes its context: gated by the selection, and under the lock the eraser leaves the alpha alone', async () => {
  const brush = { size: 20, hardness: 1, spacing: 0.02, seed: 5 };
  const left = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < 50; x++) left[y * W + x] = 255;
  const opaque = new Uint8Array(W * H * 4);
  for (let i = 0; i < opaque.length; i += 4) opaque.set([90, 90, 90, 255], i);
  const alphaAt = (bytes: Uint8Array, x: number): number => bytes[(50 * W + x) * 4 + 3];
  const path = [{ x: 10, y: 50 }, { x: 190, y: 50 }];
  const gated = engine!.liveStroke(new Uint8Array(W * H * 4), W, H, brush);
  gated.context(left, false);
  gated.push(path);
  gated.finish();
  assert(alphaAt(gated.bytes, 25) > 200 && alphaAt(gated.bytes, 100) === 0, `gated by the selection (${alphaAt(gated.bytes, 25)} / ${alphaAt(gated.bytes, 100)})`);
  gated.free();
  const eraser = { ...brush, erase: true };
  const locked = engine!.liveStroke(opaque.slice(), W, H, eraser);
  locked.context(null, true);
  locked.push(path);
  locked.finish();
  assert(alphaAt(locked.bytes, 100) === 255, `under the lock the eraser leaves the alpha (${alphaAt(locked.bytes, 100)})`);
  locked.free();
  const free = engine!.liveStroke(opaque.slice(), W, H, eraser);
  free.context(null, false);
  free.push(path);
  free.finish();
  assert(alphaAt(free.bytes, 100) < 128, `without the lock it erases (${alphaAt(free.bytes, 100)})`);
  free.free();
});

await test('a panic op returns cleanly (bad brush shape)', async () => {
  const session = engine!.session(new Uint8Array(W * H * 4), W, H);
  let threw = false;
  try {
    // an op whose brush fails to deserialize → the shell paints nothing and
    // the wrapper reports an error instead of a half-painted layer
    session.stroke({ brush: { scattering: 'not-an-object' }, points: [{ x: 5, y: 5 }] });
  } catch {
    threw = true;
  }
  assert(threw, 'a bad brush spec surfaces as an error');
});

await test('live stroke: push/composite/finish incrementally through the persistent renderer', async () => {
  const session = engine!.session(new Uint8Array(W * H * 4), W, H);
  const ls = await engine!.liveStroke(session.bytes, W, H, { size: 30, hardness: 1, spacing: 0.02, pressureSize: true }, 3);
  // first point: the walker emits lazily (needs a direction), so the first
  // composite may be empty — the dab lands on the next segment
  ls.push([{ x: 20, y: 50, pressure: 0.15 }]);
  const d1 = ls.composite();
  ls.push([{ x: 180, y: 50, pressure: 1.0 }]);
  const d2 = ls.finish();
  const widthAt = (x: number): number => {
    let top = -1, bottom = -1;
    for (let y = 0; y < H; y++) {
      if (ls.bytes[(y * W + x) * 4 + 3] > 40) {
        if (top < 0) top = y;
        bottom = y;
      }
    }
    return top < 0 ? 0 : bottom - top + 1;
  };
  const start = widthAt(30), end = widthAt(170);
  assert(end > start + 4, `pressure widens the ink through the live path: start ${start} end ${end}`);
  assert(d2.x1 > d2.x0, `finish damage sane: ${JSON.stringify(d2)}`);
  ls.free();
  session.free();
  void d1;
});

await test('live stroke incremental multi-step composite is byte-identical to one-shot session under selection and lockAlpha', () => {
  const brush = { size: 24, hardness: 0.6, opacity: 0.8, flow: 0.5, spacing: 0.05, color: [0.8, 0.2, 0.3, 1], seed: 11 };
  const base = new Uint8Array(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = (y * W + x) * 4;
    if (x >= 30 && x < 170) base.set([200, 180, 160, 255], i);
  }
  const sel = new Uint8Array(W * H);
  for (let y = 20; y < 80; y++) for (let x = 40; x < 160; x++) sel[y * W + x] = 255;
  const pts = Array.from({ length: 16 }, (_, i) => ({ x: 20 + i * 10, y: 50 + Math.sin(i * 0.5) * 15, pressure: 0.4 + 0.04 * i }));

  const s = engine!.session(base.slice(), W, H);
  s.stroke({ brush, points: pts, seed: 11 }, { selection: sel, lockAlpha: true });
  const expected = s.bytes.slice();
  s.free();

  const ls = engine!.liveStroke(base.slice(), W, H, brush, 3);
  ls.context(sel, true);
  for (const p of pts) {
    ls.push([p]);
    ls.composite();
  }
  ls.finish();
  const actual = ls.bytes.slice();
  ls.free();

  let diff = 0;
  for (let i = 0; i < expected.length; i++) if (expected[i] !== actual[i]) diff++;
  assert(diff === 0, `incremental live stroke matches one-shot session byte-for-byte (${diff} differing bytes)`);
});

await test('a live stroke with no timestamps is byte-identical to one-shot: the readers of the time (One-Euro, airbrush build-up, speed spacing)', () => {
  // The editor's live path never passes a time. The op entry reads such a point one smoothing step after the previous; the live entry used to read it as 0 — the clamp floor of One-Euro's dt — so what the time readers did live was not what the record replayed to (measured: 488, 436 and 807 differing bytes).
  const base = new Uint8Array(W * H * 4);
  const pts = Array.from({ length: 14 }, (_, i) => ({ x: 10 + i * 12, y: 50, pressure: 1 }));
  const cases: Array<[string, Record<string, unknown>]> = [
    ['One-Euro', { smoothing: { enabled: true, amount: 0.6, pulledString: false, oneEuro: true, beta: 0.01 } }],
    ['airbrush build-up', { buildUp: true, buildUpRate: 60 }],
    ['speed spacing', { spacingEnabled: false }],
  ];
  for (const [name, extra] of cases) {
    const brush = { size: 24, hardness: 0.6, opacity: 0.8, flow: 0.5, spacing: 0.05, color: [0.8, 0.2, 0.3, 1], seed: 11, ...extra };
    const s = engine!.session(base.slice(), W, H);
    s.stroke({ brush, points: pts, seed: 11 });
    const expected = s.bytes.slice();
    s.free();

    const ls = engine!.liveStroke(base.slice(), W, H, brush, 3);
    for (const p of pts) {
      ls.push([p]);
      ls.composite();
    }
    ls.finish();
    const actual = ls.bytes.slice();
    ls.free();

    let diff = 0;
    for (let i = 0; i < expected.length; i++) if (expected[i] !== actual[i]) diff++;
    assert(diff === 0, `${name}: the live stroke matches the one-shot one byte for byte (${diff} differing bytes)`);
  }
});

await test('liveStroke.free() releases its wasm canvas buffer (repeated large strokes do not leak linear memory)', () => {
  const S = 1024;
  const buf = new Uint8Array(S * S * 4);
  const brush = { size: 20, hardness: 1, spacing: 0.1, seed: 1 };
  // warm up once to establish working-set high-water mark
  const first = engine!.liveStroke(buf, S, S, brush, 3);
  first.push([{ x: 100, y: 100, pressure: 1 }, { x: 200, y: 100, pressure: 1 }]);
  first.finish();
  const afterFirst = first.bytes.buffer.byteLength;
  first.free();
  // 25 strokes × 4 MB host buffer + 8 MB renderer buffers = 300 MB if leaked;
  // with wasm_free + renderer drop, linear memory stays flat
  let afterMany = afterFirst;
  for (let i = 0; i < 25; i++) {
    const ls = engine!.liveStroke(buf, S, S, brush, 3);
    ls.push([{ x: 100, y: 100, pressure: 1 }, { x: 200, y: 100, pressure: 1 }]);
    ls.finish();
    afterMany = ls.bytes.buffer.byteLength;
    ls.free();
  }
  const growthMB = (afterMany - afterFirst) / (1024 * 1024);
  assert(growthMB < 24, `wasm memory did not grow linearly across 25 strokes (growth ${growthMB.toFixed(1)} MB)`);
});

await test('the preset list is the engine\'s, and a preset comes back as its brush — not the wrapper round it', () => {
  const list = engine!.presets();
  assert(list.length > 0 && list.every((p) => typeof p.name === 'string' && typeof p.group === 'string'), `presets: ${list.length}`);
  // wasm_preset_brush answers with { name, group, builtin, brush }; the brush
  // dialog reads the brush, and read the wrapper every field came out undefined
  const hard = engine!.presetBrush('hard round');
  assert(hard !== null, 'found by name, case-insensitively');
  assert(!('brush' in hard) && !('builtin' in hard), 'the brush, not the preset round it');
  assert(hard.size === 30 && hard.hardness === 1 && hard.tip === 'round', `Hard Round: size ${hard.size}, hardness ${hard.hardness}, tip ${JSON.stringify(hard.tip)}`);
  const flat = engine!.presetBrush('Calligraphy Flat')!;
  assert(Math.abs((flat.angle as number) - 45) < 1e-6 && Math.abs((flat.roundness as number) - 0.2) < 1e-5, `Calligraphy Flat: angle ${flat.angle}, roundness ${flat.roundness}`);
  assert(engine!.presetBrush('no such preset') === null, 'an unknown name is null');
});

rmSilent();
console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);

function rmSilent(): void {
  /* no temp dir used — the wasm is read from the repo's build dir */
}
