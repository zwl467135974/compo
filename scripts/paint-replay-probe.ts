import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createCanvas } from '@napi-rs/canvas';

const TMP = join(tmpdir(), 'compo-replay-probe2');
rmSync(TMP, { recursive: true, force: true });
mkdirSync(join(TMP, 'images'), { recursive: true });

const blank = (() => {
  const cv = createCanvas(400, 300);
  cv.getContext('2d').fillStyle = '#202030';
  cv.getContext('2d').fillRect(0, 0, 400, 300);
  return cv.toBuffer('image/png');
})();
writeFileSync(join(TMP, 'images', 'a.png'), blank);
writeFileSync(join(TMP, 'images', 'b.png'), blank);
writeFileSync(join(TMP, 'images', 'c.png'), blank);
writeFileSync(join(TMP, 'images', 'd.png'), blank);
writeFileSync(join(TMP, 'manifest.json'), JSON.stringify({
  format: 'compo-project', version: 13, canvas: { width: 400, height: 300 },
  layers: [
    { id: 'a', kind: 'image', imageFile: 'images/a.png' },
    { id: 'b', kind: 'image', imageFile: 'images/b.png' },
    { id: 'c', kind: 'image', imageFile: 'images/c.png' },
    { id: 'd', kind: 'image', imageFile: 'images/d.png' },
  ],
}) + '\n');

const points = Array.from({ length: 30 }, (_, i) => ({
  x: 40 + i * 11, y: 150 + Math.sin(i * 0.6) * 60,
  pressure: 0.3 + 0.7 * Math.abs(Math.sin(i * 0.4)),
  tiltX: Math.sin(i * 0.2) * 30, rotation: (i * 7) % 360, timeMs: i * 16,
}));
const brush = { size: 26, hardness: 0.4, spacing: 0.08, scattering: { enabled: true, scatter: { jitter: 0.4 } } };

const NATIVE = join(process.cwd(), 'engine-rs', 'target', 'release', 'compo-rs.exe');
const run = (ops: unknown[]) => {
  const opsPath = join(TMP, `ops-${Math.random()}.json`);
  writeFileSync(opsPath, JSON.stringify(ops));
  const r = spawnSync(NATIVE, ['apply', TMP, opsPath], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`native apply failed: ${r.stderr || r.stdout}`);
};

// A: explicit seed 123 + record
run([{ op: 'strokePath', id: 'a', brush, points, seed: 123, record: true }]);
const manifest = JSON.parse(readFileSync(join(TMP, 'manifest.json'), 'utf8'));
const rec = manifest.layers[0].strokes[0];
console.log('recorded seed:', rec.seed, 'recorded size:', rec.brush.size, 'recorded points:', rec.points.length);

// B1: replay with the same explicit op (brush + points + seed 123)
run([{ op: 'strokePath', id: 'b', brush, points, seed: 123 }]);
const hash = (buf: Buffer) => {
  let h = 0xcbf29ce484222325n;
  for (const byte of buf) { h ^= BigInt(byte); h = (h * 0x100000001b3n) & 0xffffffffffffffffn; }
  return h.toString(16);
};
const read = (f: string) => readFileSync(join(TMP, 'images', f));
const ha = hash(read('a.png')), hb = hash(read('b.png'));
console.log(`A vs B1 (same op, explicit seed): ${ha === hb ? 'SAME' : 'DIFF'}`);

// reset layer b before the record replay
writeFileSync(join(TMP, 'images', 'b.png'), blank);
// B2: replay from the RECORD (brush JSON round-tripped)
run([{ op: 'strokePath', id: 'b', brush: rec.brush, points: rec.points, seed: rec.seed }]);
const hb2 = hash(read('b.png'));
console.log(`A vs B2 (replay from the record): ${ha === hb2 ? 'SAME' : 'DIFF'}`);

// C (T13): symmetry — replay from a record that carries the symmetry field;
// the mirror passes must render identically to the original symmetric op
const brushSym = { size: 26, hardness: 0.4, spacing: 0.08 };
const ptsSym = points.map((p) => ({ ...p, x: Math.min(p.x, 60) }));
const symmetry = { mode: 'vertical', center: [128, 150] };
run([{ op: 'strokePath', id: 'c', brush: brushSym, points: ptsSym, seed: 123, symmetry, record: true }]);
const manifest2 = JSON.parse(readFileSync(join(TMP, 'manifest.json'), 'utf8'));
const recSym = manifest2.layers[2].strokes[0];
writeFileSync(join(TMP, 'images', 'd.png'), blank);
run([{ op: 'strokePath', id: 'd', brush: recSym.brush, points: recSym.points, seed: recSym.seed, symmetry: recSym.symmetry }]);
const hc = hash(read('c.png'));
const hd = hash(read('d.png'));
console.log('symmetry in record:', recSym.symmetry?.mode ?? 'MISSING');
console.log(`C vs D (symmetric record replay): ${hc === hd ? 'SAME' : 'DIFF'}`);
