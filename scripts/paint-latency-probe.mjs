// T11 latency instrument — first-stamp latency through the wasm shell:
// session open → stroke call → damage return, measured cold and warm over
// N strokes. The budget gate uses these numbers (measure first, then gate).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const wasmPath = join(process.cwd(), 'engine-rs', 'target', 'wasm32-unknown-unknown', 'release', 'compo_paint_wasm.wasm');
const { instance } = await WebAssembly.instantiate(readFileSync(wasmPath), {});
const e = instance.exports;

const W = 4000, H = 3000; // 12 MP — an 8K-class half-canvas stress size
const bufPtr = e.wasm_alloc(W * H * 4);
const mem = new Uint8Array(e.memory.buffer, bufPtr, W * H * 4);
mem.fill(0);

const t0 = performance.now();
const opBytes = new TextEncoder().encode(JSON.stringify({
  brush: { size: 300, hardness: 0.4, spacing: 0.05 },
  points: [{ x: 200, y: 1500, pressure: 1 }, { x: 220, y: 1500, pressure: 1 }],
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
console.log(`canvas ${W}x${H} (12 MP), brush 300 px soft:`);
console.log(`  cold first stamp (incl. one-time module warm-up): ${ms(tFirst)}`);
console.log(`  warm stamps: p50 ${ms(warm[4])} / p95 ${ms(warm[8])} / max ${ms(warm[9])}`);
console.log(`  op JSON: ${opBytes.length} bytes`);
console.log(`  damage packed: ${first.packed > 0 ? 'ok' : 'EMPTY'}`);
e.wasm_free(opPtr, opBytes.length);
e.wasm_free(bufPtr, W * H * 4);
