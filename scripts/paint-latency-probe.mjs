// T11 latency instrument — first-stamp latency through the wasm shell:
// session open → stroke call → damage return, measured cold and warm over
// N strokes. The budget gate uses these numbers (measure first, then gate).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const wasmPath = join(process.cwd(), 'engine-rs', 'target', 'wasm32-unknown-unknown', 'release', 'compo_paint_wasm.wasm');
const { instance } = await WebAssembly.instantiate(readFileSync(wasmPath), {});
const e = instance.exports;

// T19: TRUE 8K (7680×4320 = 33 MP) + the 300 px brush — the ticket's budget
// size. Env overrides: W/H/BRUSH for what-if runs.
const W = Number(process.env.PROBE_W ?? 7680), H = Number(process.env.PROBE_H ?? 4320);
const BRUSH = Number(process.env.PROBE_BRUSH ?? 300);
const bufPtr = e.wasm_alloc(W * H * 4);
const mem = new Uint8Array(e.memory.buffer, bufPtr, W * H * 4);
mem.fill(0);

const t0 = performance.now();
const opBytes = new TextEncoder().encode(JSON.stringify({
  brush: { size: BRUSH, hardness: 0.4, spacing: 0.05 },
  points: [{ x: 200, y: Math.floor(H / 2), pressure: 1 }, { x: 220, y: Math.floor(H / 2), pressure: 1 }],
}));
const opPtr = e.wasm_alloc(opBytes.length);
const tAlloc = performance.now();
const stamp = () => {
  const t = performance.now();
  new Uint8Array(e.memory.buffer, opPtr, opBytes.length).set(opBytes);
  const packed = Number(e.wasm_stroke_safe(bufPtr, W, H, opPtr, opBytes.length));
  return { t: performance.now() - t, packed };
};

// cold first stamp (engine init inside: brushes, coverage tiles)
const first = stamp();
const tFirst = performance.now() - t0;

// warm stamps: 10 more along the path
const warm = [];
for (let i = 0; i < 10; i++) {
  const r = stamp();
  warm.push(r.t);
}
warm.sort((a, b) => a - b);
const ms = (v) => `${v.toFixed(1)} ms`;
console.log(`canvas ${W}x${H} (${Math.round(W * H / 1e6)} MP), brush ${BRUSH} px soft:`);
console.log(`  cold first stamp (incl. one-time module warm-up): ${ms(tFirst)}`);
console.log(`  warm stamps: p50 ${ms(warm[4])} / p95 ${ms(warm[8])} / max ${ms(warm[9])}`);
console.log(`  op JSON: ${opBytes.length} bytes`);
console.log(`  damage packed: ${first.packed > 0 ? 'ok' : 'EMPTY'}`);
e.wasm_free(opPtr, opBytes.length);
e.wasm_free(bufPtr, W * H * 4);
