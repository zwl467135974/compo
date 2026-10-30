#!/usr/bin/env node
/**
 * Runs every page's `verify:` command against a fixture project, optionally
 * after applying a scenario (an ops batch) so the check exercises the
 * capability instead of only the fixture.
 *
 *   node scripts/manual-verify.mjs
 *   node scripts/manual-verify.mjs --only cut-subject
 *   node scripts/manual-verify.mjs --fixture demo/sunset.compo
 *
 * A page may declare:
 *   scenario: mask-region     → docs/manual/scenarios/mask-region.json
 *   expect: point[0].r>200;point[1].r<30
 *
 * Exit code alone is not enough: probe output is parsed, coordinates are
 * bounds-checked, and every `expect` expression is evaluated.
 */
import { execSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const only = args.includes('--only') ? args[args.indexOf('--only') + 1] : null;
const fixtureArg = args.includes('--fixture') ? args[args.indexOf('--fixture') + 1] : 'demo/sunset.compo';
const FIXTURE = resolve(ROOT, fixtureArg);
const SCENARIOS = join(ROOT, 'docs', 'manual', 'scenarios');

function frontmatter(file) {
  const text = readFileSync(file, 'utf8');
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!m) return {};
  const meta = {};
  for (const line of m[1].split(/\r?\n/)) {
    const i = line.indexOf(':');
    if (i < 0) continue;
    meta[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return meta;
}

function normalize(cmd, dir) {
  return cmd
    .trim()
    .replace(/^compo\s+/, 'npx tsx src/cli.ts ')
    .replaceAll('<dir>', dir.replaceAll('\\', '/'))
    .replaceAll('/tmp/', tmpdir().replaceAll('\\', '/') + '/');
}

function run(cmd) {
  return execSync(cmd, { cwd: ROOT, stdio: 'pipe', timeout: 90000, shell: true }).toString();
}

/** Probe JSON: bounds, coverage, then the page's own expectations. */
function assertProbe(stdout, expect) {
  let data;
  try {
    data = JSON.parse(stdout);
  } catch {
    return 'probe output is not JSON';
  }
  const W = data.canvas?.width;
  const H = data.canvas?.height;
  if (!W || !H) return 'probe returned an empty canvas';
  for (const p of data.points ?? []) {
    if (!(p.x >= 0 && p.x < W && p.y >= 0 && p.y < H)) return `point ${p.x},${p.y} is outside ${W}x${H}`;
  }
  for (const r of data.regions ?? []) {
    if (!(r.x >= 0 && r.y >= 0 && r.x + r.w <= W && r.y + r.h <= H)) {
      return `region ${r.x},${r.y},${r.w},${r.h} is outside ${W}x${H}`;
    }
    if (typeof r.coverage !== 'number' || r.coverage < 0 || r.coverage > 1) {
      return `region ${r.x},${r.y} has no valid coverage`;
    }
  }
  for (const expr of (expect ?? '').split(';').map((s) => s.trim()).filter(Boolean)) {
    const m = expr.match(/^(point|region)\[(\d+)\]\.(a|r|g|b|coverage)\s*(>=|<=|==|>|<)\s*([\d.]+)$/);
    if (!m) return `bad expect expression: ${expr}`;
    const [, kind, idx, field, op, num] = m;
    const list = kind === 'point' ? data.points : data.regions;
    const item = list?.[Number(idx)];
    if (!item) return `expect ${expr}: no ${kind}[${idx}] in probe output`;
    const actual = Number(item[field]);
    const want = Number(num);
    const ok =
      op === '==' ? actual === want :
      op === '>' ? actual > want :
      op === '<' ? actual < want :
      op === '>=' ? actual >= want : actual <= want;
    if (!ok) return `expect ${expr} failed (${field} = ${actual})`;
  }
  return null;
}

const pages = [];
for (const dir of ['capabilities', 'tasks']) {
  const d = join(ROOT, 'docs', 'manual', 'zh-CN', dir);
  if (!existsSync(d)) continue;
  for (const f of readdirSync(d)) if (f.endsWith('.md')) pages.push(join(d, f));
}

// One run per (scenario, command) pair — pages that share a scenario share the
// expensive apply + probe.
const jobs = new Map();
for (const file of pages) {
  const meta = frontmatter(file);
  if (meta.status !== 'done' || !meta.verify) continue;
  if (only && meta.id !== only) continue;
  const key = `${meta.scenario ?? '-'}|${meta.verify}`;
  if (!jobs.has(key)) jobs.set(key, { scenario: meta.scenario ?? null, verify: meta.verify, expect: meta.expect ?? '', ids: [] });
  jobs.get(key).ids.push(meta.id);
}

const results = [];
for (const job of jobs.values()) {
  // Only a scenario needs a writable copy; a plain probe/validate can read the
  // fixture in place (it is 80 MB — copying it for every page is waste).
  const dir = job.scenario ? mkdtempSync(join(tmpdir(), 'manual-verify-')) : FIXTURE;
  const started = Date.now();
  try {
    if (job.scenario) {
      cpSync(FIXTURE, dir, { recursive: true });
      const scenario = join(SCENARIOS, `${job.scenario}.json`);
      if (!existsSync(scenario)) throw new Error(`scenario ${job.scenario}.json not found`);
      run(`npx tsx src/cli.ts apply "${dir}" "${scenario}"`);
    }
    const cmd = normalize(job.verify, dir);
    const stdout = run(cmd);
    const bad =
      cmd.includes('cli.ts probe') ? assertProbe(stdout, job.expect) :
      cmd.includes('cli.ts validate') && !stdout.trimStart().startsWith('OK') ? 'validate did not report OK' :
      null;
    for (const id of job.ids) results.push({ id, ok: !bad, ms: Date.now() - started, cmd, out: bad ?? '' });
  } catch (e) {
    const out = `${e.stdout?.toString() ?? ''}${e.stderr?.toString() ?? ''}`.trim().split(/\r?\n/).slice(-3).join(' | ');
    for (const id of job.ids) results.push({ id, ok: false, ms: Date.now() - started, cmd: job.verify, out: (out || e.message).slice(0, 300) });
  } finally {
    if (job.scenario) rmSync(dir, { recursive: true, force: true });
  }
}

const passed = results.filter((r) => r.ok).length;
console.log(`manual:verify — ${passed}/${results.length} pages pass (${jobs.size} unique runs, fixture ${fixtureArg})`);
for (const r of results) {
  if (!r.ok) console.log(`  FAIL ${r.id}\n       ${r.cmd}\n       ${r.out}`);
}
if (passed !== results.length) process.exitCode = 1;
