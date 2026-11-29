/**
 * The photo's pixels as numbers — to read a feature by its values before a
 * rule is written for it (where a line is, how wide a band is, what is cool
 * and what is warm). All on the card's photo unless an image is named.
 *
 * Run, from the repo root:
 *   npx tsx scripts/painted-portrait-pixels.ts box <x0> <y0> <x1> <y1>
 *       luma, R−G and G−B of every pixel in the box, as three tables
 *   npx tsx scripts/painted-portrait-pixels.ts row <y> <x0> <x1> <image> [<image>...]
 *       one row of up to a few pictures, r,g,b each — where a difference comes from
 *   npx tsx scripts/painted-portrait-pixels.ts rgba <y> <x0> <x1> <image>
 *       one row of one picture, alpha included (a layer of strokes)
 *   npx tsx scripts/painted-portrait-pixels.ts map <x0> <y0> <x1> <y1> [step]
 *       the luma as characters and the parse as class digits beside it
 *
 * An image is one of the card's names (`photo`, `deliverable`, `hand-made`)
 * or a path from the repo root with its extension.
 */
import { faceParseClassNames } from '../src/paint/face-parse-core.js';
import { load, rgba, resolveImage } from './painted-portrait-look.js';

const USAGE = 'usage: npx tsx scripts/painted-portrait-pixels.ts box <x0> <y0> <x1> <y1> | row <y> <x0> <x1> <image>... | rgba <y> <x0> <x1> <image> | map <x0> <y0> <x1> <y1> [step]';
const [what, ...rest] = process.argv.slice(2);
/** the first `count` arguments as whole numbers */
const ints = (count: number): number[] => {
  const out = rest.slice(0, count).map(Number);
  if (out.length < count || out.some((v) => !Number.isInteger(v))) { console.error(USAGE); process.exit(2); }
  return out;
};
/** luma at a byte index of an RGBA buffer */
const luma = (d: Uint8ClampedArray, i: number): number => 0.299 * d[i]! + 0.587 * d[i + 1]! + 0.114 * d[i + 2]!;
const pad = (v: number): string => String(v).padStart(5);

if (what === 'box') {
  const [x0, y0, x1, y1] = ints(4) as [number, number, number, number];
  const p = await rgba(resolveImage('photo'));
  const count = x1 - x0 + 1;
  const head = (title: string): void => { console.log(title); console.log('      ' + Array.from({ length: count }, (_, k) => pad(x0 + k)).join('')); };
  const table = (title: string, f: (i: number) => number): void => {
    head(title);
    for (let y = y0; y <= y1; y++) console.log(`${String(y).padStart(4)}  ` + Array.from({ length: count }, (_, k) => f((y * p.w + x0 + k) * 4).toFixed(1).padStart(5)).join(''));
  };
  table('luma', (i) => luma(p.d, i));
  table('R−G', (i) => p.d[i]! - p.d[i + 1]!);
  table('G−B', (i) => p.d[i + 1]! - p.d[i + 2]!);
} else if (what === 'row') {
  const [y, x0, x1] = ints(3) as [number, number, number];
  const files = rest.slice(3);
  if (!files.length) { console.error(USAGE); process.exit(2); }
  const pics = [];
  for (const f of files) pics.push(await rgba(resolveImage(f)));
  console.log(`row ${y}, x ${x0}..${x1}: ${files.join(' | ')}`);
  for (let x = x0; x <= x1; x++) console.log(pad(x) + '  ' + pics.map((p) => { const i = (y * p.w + x) * 4; return `${p.d[i]},${p.d[i + 1]},${p.d[i + 2]}`.padStart(14); }).join(''));
} else if (what === 'rgba') {
  const [y, x0, x1] = ints(3) as [number, number, number];
  const file = rest[3];
  if (!file) { console.error(USAGE); process.exit(2); }
  const p = await rgba(resolveImage(file));
  console.log(`row ${y}, x ${x0}..${x1} of ${file}`);
  for (let x = x0; x <= x1; x++) { const i = (y * p.w + x) * 4; console.log(`${pad(x)}  ${p.d[i]},${p.d[i + 1]},${p.d[i + 2]}  a ${p.d[i + 3]}`); }
} else if (what === 'map') {
  const [x0, y0, x1, y1] = ints(4) as [number, number, number, number];
  const step = rest[4] === undefined ? 1 : Number(rest[4]);
  if (!Number.isInteger(step) || step < 1) { console.error(USAGE); process.exit(2); }
  const { w, d, labels } = await load();
  const names = faceParseClassNames();
  const ramp = '@%#*+=-:. ';
  let head = '      ';
  for (let x = x0; x <= x1; x += step) head += x % 10 === 0 ? String((x / 10) % 10) : (x % 5 === 0 ? '+' : ' ');
  console.log(head);
  const seen = new Set<number>();
  for (let y = y0; y <= y1; y += step) {
    let line = `${String(y).padStart(5)} `;
    for (let x = x0; x <= x1; x += step) line += ramp[Math.min(ramp.length - 1, Math.max(0, Math.round(luma(d, (y * w + x) * 4) / 25.6)))];
    line += '   ';
    for (let x = x0; x <= x1; x += step) { const c = labels[y * w + x]; seen.add(c); line += c.toString(16); }
    console.log(line);
  }
  console.log('parse: ' + [...seen].sort((a, b) => a - b).map((c) => `${c.toString(16)} ${names[c] ?? '?'}`).join(' · '));
} else { console.error(USAGE); process.exit(2); }
