#!/usr/bin/env node
/**
 * Runs every page's `verify:` command against a fixture project.
 *
 * The manual's claim is that each page ends with something checkable. This is
 * what makes that claim true instead of decorative: a page whose command no
 * longer runs is a broken page, even if its prose still reads well.
 *
 * Commands are deduped — most pages share one of a handful of probes — so a
 * full run costs a few seconds, not 84 CLI startups.
 *
 *   node scripts/manual-verify.mjs                 all pages, default fixture
 *   node scripts/manual-verify.mjs --only cut-subject
 *   node scripts/manual-verify.mjs --fixture demo/sunset.compo
 */
import { execSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const only = args.includes('--only') ? args[args.indexOf('--only') + 1] : null;
const fixtureArg = args.includes('--fixture') ? args[args.indexOf('--fixture') + 1] : 'demo/sunset.compo';
const FIXTURE = resolve(ROOT, fixtureArg).replaceAll('\\', '/');
const TMP = tmpdir().replaceAll('\\', '/');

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

function normalize(cmd) {
  return cmd
    .trim()
    .replace(/^compo\s+/, 'npx tsx src/cli.ts ')
    .replaceAll('<dir>', FIXTURE)
    .replaceAll('/tmp/', TMP + '/');
}

const pages = [];
for (const dir of ['capabilities', 'tasks']) {
  const d = join(ROOT, 'docs', 'manual', 'zh-CN', dir);
  if (!existsSync(d)) continue;
  for (const f of readdirSync(d)) if (f.endsWith('.md')) pages.push(join(d, f));
}

const byCommand = new Map();
for (const file of pages) {
  const meta = frontmatter(file);
  if (meta.status !== 'done' || !meta.verify) continue;
  if (only && meta.id !== only) continue;
  const cmd = normalize(meta.verify);
  if (!byCommand.has(cmd)) byCommand.set(cmd, []);
  byCommand.get(cmd).push(meta.id);
}

const results = [];
for (const [cmd, ids] of byCommand) {
  // `compo new` refuses a non-empty directory — clear the target first
  const newTarget = cmd.match(/src\/cli\.ts new (\S+)/);
  if (newTarget) execSync(`rm -rf "${newTarget[1]}"`, { cwd: ROOT, shell: true });
  const started = Date.now();
  try {
    execSync(cmd, { cwd: ROOT, stdio: 'pipe', timeout: 90000, shell: true });
    for (const id of ids) results.push({ id, ok: true, ms: Date.now() - started, cmd });
  } catch (e) {
    const out = `${e.stdout?.toString() ?? ''}${e.stderr?.toString() ?? ''}`
      .trim()
      .split(/\r?\n/)
      .slice(-3)
      .join(' | ');
    for (const id of ids) results.push({ id, ok: false, ms: Date.now() - started, cmd, out: out.slice(0, 300) });
  }
}

const passed = results.filter((r) => r.ok).length;
console.log(`manual:verify — ${passed}/${results.length} pages pass (${byCommand.size} unique commands, fixture ${fixtureArg})`);
for (const r of results) {
  if (!r.ok) console.log(`  FAIL ${r.id}\n       ${r.cmd}\n       ${r.out}`);
}
if (passed !== results.length) process.exitCode = 1;
