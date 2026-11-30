/**
 * The editor runs in a browser: every engine module it reaches through its
 * static imports must be dual-target. A `node:fs` import in one of them does
 * not fail typecheck — the editor's tsconfig does not look into src/ that way
 * — it fails the page, at load, with "externalized for browser
 * compatibility". That happened once (src/hygiene.ts carried the disk walk
 * next to the pure functions the editor's dialog needed). This walks the
 * import graph the way the bundler does and names the file and the import.
 * Run: npx tsx test/dual-target.test.ts
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { builtinModules } from 'node:module';

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const rel = (p: string): string => relative(ROOT, p).split(sep).join('/');
const BUILTINS = new Set(builtinModules);
/** packages that have no browser build: the CLI's rasterizer, the native ML runtime */
const NODE_ONLY = new Set(['@napi-rs/canvas', 'onnxruntime-node']);

/** static and dynamic import specifiers of a source file */
const SPECS = /\b(?:import\s+(?:type\s+)?(?:[^'"]*?\s+from\s+)?|export\s+[^'"]*?\s+from\s+|import\s*\(\s*)['"]([^'"]+)['"]/g;
const specsOf = (text: string): string[] => {
  const out: string[] = [];
  for (const m of text.matchAll(SPECS)) out.push(m[1]);
  return out;
};
/** is this specifier written as a type-only import? (erased at runtime) */
const typeOnly = (text: string, spec: string): boolean => new RegExp(`\\bimport\\s+type\\s+[^'"]*?['"]${spec.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}['"]`).test(text)
  || new RegExp(`\\bexport\\s+type\\s+[^'"]*?['"]${spec.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}['"]`).test(text);

/** a relative specifier as the bundler resolves it: `.js` names a `.ts` file */
function targetOf(fromFile: string, spec: string): string | null {
  if (!spec.startsWith('.')) return null;
  const base = resolve(dirname(fromFile), spec);
  const candidates = [base, base.replace(/\.js$/, '.ts'), base.replace(/\.mjs$/, '.mts'), `${base}.ts`, `${base}.tsx`, join(base, 'index.ts')];
  for (const c of candidates) if (existsSync(c) && statSync(c).isFile()) return c;
  return null;
}

const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : e.name.endsWith('.ts') && !e.name.endsWith('.d.ts') ? [join(dir, e.name)] : []));
const seen = new Set<string>();
/** the first file that imported each reached file: when the gate fails, it names the path in */
const importer = new Map<string, string>();
const queue = files(join(ROOT, 'editor/src'));
while (queue.length) {
  const file = queue.pop()!;
  if (seen.has(file)) continue;
  seen.add(file);
  const text = readFileSync(file, 'utf8');
  for (const spec of specsOf(text)) {
    // a type-only import is erased before the page loads: the walk does not
    // pass through it, as the bundler does not (an editor file may name an
    // op's TYPE without the op module — and everything under it — entering
    // the bundle)
    if (typeOnly(text, spec)) continue;
    const t = targetOf(file, spec);
    if (t) {
      if (!importer.has(t)) importer.set(t, file);
      queue.push(t);
    }
  }
}
const reached = [...seen].map(rel).filter((p) => p.startsWith('src/')).sort();
assert(reached.length > 20, `the walk reaches the engine (${reached.length} files) — a broken resolver would pass this test by finding nothing`);

const bad: string[] = [];
for (const p of reached) {
  const text = readFileSync(join(ROOT, p), 'utf8');
  for (const spec of specsOf(text)) {
    if (spec.startsWith('.') || typeOnly(text, spec)) continue;
    const bare = spec.startsWith('node:') ? spec.slice(5) : spec;
    if (spec.startsWith('node:') || BUILTINS.has(bare) || NODE_ONLY.has(spec)) bad.push(`${p}: '${spec}'`);
  }
}
console.log(`  ${reached.length} engine modules reached from editor/src; ${bad.length} host-only imports among them`);
for (const b of bad) console.log(`  ${b}`);
// the way in: the engine file that is not like the others was imported by
// one of the editor's own files — name that edge, and the editor files new on the path
if (bad.length) {
  const of = [...seen].map(rel).filter((p) => p.startsWith('src/'));
  const edge = of.find((p) => {
    const from = importer.get(join(ROOT, p));
    return from ? rel(from).startsWith('editor/') : false;
  });
  const via = (p: string): string[] => {
    const out: string[] = [];
    for (let cur = join(ROOT, p); ; ) {
      const from = importer.get(cur);
      if (!from) break;
      out.push(rel(from));
      cur = from;
    }
    return out;
  };
  const guilty = of.filter((p) => p === 'src/ops.ts' || p.endsWith('/ops.ts'))[0] ?? of[of.length - 1];
  console.log(`  the way in: ${guilty} was reached through ${via(guilty).slice(0, 3).join(' ← ')}${edge ? ` (first engine file an editor file imports: ${edge})` : ''}`);
}
assert(bad.length === 0, `the editor would fail at load:\n    ${bad.join('\n    ')}`);
console.log('\n1 passed, 0 failed');
