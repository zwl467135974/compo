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

rmSilent();
console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);

function rmSilent(): void {
  /* no temp dir used — the wasm is read from the repo's build dir */
}
