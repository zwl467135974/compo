#!/usr/bin/env node
/**
 * Manual pipeline — one source, three projections.
 *
 *   node scripts/manual.mjs build      docs/manual/en → skills/ (agent pack)
 *   node scripts/manual.mjs check      frontmatter + op/tool existence + bilingual + freshness
 *   node scripts/manual.mjs coverage   how many pages each family still needs
 *   node scripts/manual.mjs stubs      scaffold a zh-CN page for every uncovered op/tool
 *
 * The manual page is the only hand-written artifact. Everything under skills/
 * is generated; `check` fails when it is stale, so the pack can be committed
 * without ever being edited by hand.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const MANUAL = join(ROOT, 'docs', 'manual');
const SKILLS = join(ROOT, 'skills');

// ---------------------------------------------------------------- sources
const opsSrc = readFileSync(join(ROOT, 'src', 'ops.ts'), 'utf8');
const OPS = new Set([...opsSrc.matchAll(/case '([a-zA-Z]+)':/g)].map((m) => m[1]));
const mcpSrc = readFileSync(join(ROOT, 'src', 'mcp.ts'), 'utf8');
const TOOLS = new Set([...mcpSrc.matchAll(/server\.tool\(\s*'([a-z_]+)'/g)].map((m) => m[1]));

/** Family targets from docs/manual/README.md — the "how to finish" counter. */
const FAMILIES = {
  basics: 14,
  'selection-mask': 8,
  'layers-blend': 8,
  'tone-color': 8,
  retouch: 7,
  'draw-type': 9,
  filters: 8,
  files: 6,
  batch: 6,
};

/** Which family an op belongs to, for `stubs`. Best-effort, editable after. */
const OP_FAMILY = {
  setMask: 'selection-mask',
  clearMask: 'selection-mask',
  setMaskSource: 'selection-mask',
  cleanMatte: 'selection-mask',
  addPath: 'selection-mask',
  updatePath: 'selection-mask',
  deletePath: 'selection-mask',
  pathToMask: 'selection-mask',
  pathFromImage: 'selection-mask',
  addLayer: 'layers-blend',
  updateLayer: 'layers-blend',
  removeLayer: 'layers-blend',
  reorderLayer: 'layers-blend',
  setLayerAnimation: 'layers-blend',
  strokePath: 'draw-type',
  paintGradient: 'draw-type',
  heal: 'retouch',
  liquify: 'filters',
  warp: 'filters',
  applyLensProfile: 'filters',
  importImage: 'files',
  replaceImage: 'files',
};

const ALIASES = {
  when: ['什么时候用', 'When to use it', 'When to use'],
  steps: ['三步上手', 'Three steps', '步骤', 'Steps'],
  params: ['参数怎么选', 'Choosing a model', '参数', 'Parameters'],
  traps: ['常见坑', 'Traps', 'Common failures', '常见失败'],
  verify: ['验证', 'Verify'],
  ps: ['和 PS 的差别', 'Difference from Photoshop'],
};

// ---------------------------------------------------------------- parsing
function parsePage(file) {
  const text = readFileSync(file, 'utf8');
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (!m) return { meta: {}, body: text, file };
  const meta = {};
  for (const line of m[1].split(/\r?\n/)) {
    const i = line.indexOf(':');
    if (i < 0) continue;
    const k = line.slice(0, i).trim();
    let v = line.slice(i + 1).trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    if (v) meta[k] = v;
  }
  return { meta, body: text.slice(m[0].length), file };
}

function sections(body) {
  const out = new Map();
  let cur = null;
  let buf = [];
  for (const line of body.split(/\r?\n/)) {
    const h = line.match(/^##\s+(.+?)\s*$/);
    if (h) {
      if (cur) out.set(cur, buf.join('\n').trim());
      cur = h[1];
      buf = [];
    } else if (cur) buf.push(line);
  }
  if (cur) out.set(cur, buf.join('\n').trim());
  return out;
}

function section(secs, key) {
  for (const alias of ALIASES[key] ?? []) {
    if (secs.has(alias)) return secs.get(alias);
  }
  return '';
}

function numberedList(md) {
  const items = [];
  let cur = null;
  for (const line of (md || '').split(/\r?\n/)) {
    const m = line.match(/^\s*\d+\.\s+(.*)$/);
    if (m) {
      if (cur) items.push(cur);
      cur = m[1].trim();
    } else if (cur && line.trim()) {
      cur += ' ' + line.trim();
    }
  }
  if (cur) items.push(cur);
  return items;
}

function bullets(md) {
  const items = [];
  let cur = null;
  for (const line of (md || '').split(/\r?\n/)) {
    const m = line.match(/^\s*[-*]\s+(.*)$/);
    if (m) {
      if (cur) items.push(cur);
      cur = m[1].trim();
    } else if (cur && line.trim() && !line.trim().startsWith('|')) {
      cur += ' ' + line.trim();
    }
  }
  if (cur) items.push(cur);
  return items;
}

function tableRows(md) {
  const rows = [];
  let header = null;
  for (const line of (md || '').split(/\r?\n/)) {
    if (!line.trim().startsWith('|')) continue;
    const cells = line.split('|').slice(1, -1).map((c) => c.trim());
    if (!cells.length || cells.every((c) => /^:?-{2,}:?$/.test(c) || c === '')) continue;
    if (!header) header = cells;
    else rows.push(cells);
  }
  return { header, rows };
}

/** Split a Verify section into the runnable command and the notes after it. */
function verifyParts(md) {
  const text = (md || '').trim();
  const fenced = text.match(/```[a-z]*\r?\n([\s\S]*?)```/);
  if (fenced) {
    return { command: fenced[1].trim(), notes: text.replace(fenced[0], '').trim() };
  }
  const firstLine = text.split(/\r?\n/)[0].trim();
  return { command: firstLine, notes: text.slice(firstLine.length).trim() };
}

function pages(lang) {
  const out = [];
  for (const dir of ['capabilities', 'tasks']) {
    const d = join(MANUAL, lang, dir);
    if (!existsSync(d)) continue;
    for (const f of readdirSync(d)) if (f.endsWith('.md')) out.push(parsePage(join(d, f)));
  }
  return out;
}

function opsOf(meta) {
  const list = [];
  if (meta.op) list.push(...meta.op.split(',').map((s) => s.trim()).filter(Boolean));
  if (meta.ops) list.push(...meta.ops.split(',').map((s) => s.trim()).filter(Boolean));
  return list;
}

const slug = (s) => s.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase();
const plain = (s) => s.replace(/\*\*(.+?)\*\*/g, '$1').replace(/`([^`]+)`/g, '$1');

// ---------------------------------------------------------------- ui labels
/** Every 「label」 in a page's ui path and steps must exist in the editor
 *  source. This is the per-page check prose cannot give: an invented menu
 *  item is caught here, not by a reader months later. */
function uiCheck() {
  const dir = join(ROOT, 'editor', 'src');
  const corpus = [
    readFileSync(join(ROOT, 'editor', 'index.html'), 'utf8'),
    ...readdirSync(dir).filter((f) => f.endsWith('.ts')).map((f) => readFileSync(join(dir, f), 'utf8')),
  ].join('\n');
  const problems = [];
  for (const p of pages('zh-CN')) {
    const secs = sections(p.body);
    for (const src of [p.meta.ui ?? '', section(secs, 'steps')]) {
      for (const m of src.matchAll(/「([^」]+)」/g)) {
        for (const part of m[1].split(/[\/→+、]/)) {
          const label = part.replace(/（[^）]*）/g, '').replace(/\([^)]*\)/g, '').replace(/…/g, '').trim();
          if (label.length < 2) continue;
          if (!corpus.includes(label)) problems.push(`${p.meta.id}: 「${label}」 is not a label in the editor source`);
        }
      }
    }
  }
  return problems;
}

// ---------------------------------------------------------------- check
function check() {
  const problems = [];
  const zh = pages('zh-CN');
  const en = pages('en');
  const zhIds = new Set(zh.map((p) => p.meta.id));
  const enIds = new Set(en.map((p) => p.meta.id));

  for (const p of [...zh, ...en]) {
    const rel = p.file.replace(ROOT + '\\', '').replace(ROOT + '/', '').replaceAll('\\', '/');
    const m = p.meta;
    for (const key of ['id', 'kind', 'status']) {
      if (!m[key]) problems.push(`${rel}: missing "${key}"`);
    }
    if (m.kind && !['concept', 'capability', 'task'].includes(m.kind)) {
      problems.push(`${rel}: kind "${m.kind}" is not concept|capability|task`);
    }
    if (m.status && !['stub', 'draft', 'done'].includes(m.status)) {
      problems.push(`${rel}: status "${m.status}" is not stub|draft|done`);
    }
    if (m.id && m.id !== basename(p.file, '.md')) {
      problems.push(`${rel}: id "${m.id}" does not match the file name`);
    }
    if (m.status === 'done') {
      if (!m.ui || m.ui === 'TODO') problems.push(`${rel}: done page has no real ui path`);
      if (!m.verify || m.verify === 'TODO') problems.push(`${rel}: done page has no verify command`);
    }
    for (const op of opsOf(m)) {
      if (!OPS.has(op)) problems.push(`${rel}: op "${op}" does not exist in src/ops.ts`);
    }
    if (m.tool && !TOOLS.has(m.tool) && !m.tool.startsWith('compo ')) {
      problems.push(`${rel}: tool "${m.tool}" is not an MCP tool in src/mcp.ts`);
    }
    if (m.family && !(m.family in FAMILIES)) {
      problems.push(`${rel}: family "${m.family}" is not one of ${Object.keys(FAMILIES).join(', ')}`);
    }
  }

  for (const id of zhIds) if (!enIds.has(id)) problems.push(`en/: missing translation for "${id}"`);
  for (const id of enIds) if (!zhIds.has(id)) problems.push(`zh-CN/: missing source page for "${id}"`);

  // a page is only "done" when both languages are done — otherwise the skill
  // pack silently ships half a capability
  const statusOf = (list) => new Map(list.map((p) => [p.meta.id, p.meta.status]));
  const zhStatus = statusOf(zh);
  const enStatus = statusOf(en);
  for (const [id, s] of zhStatus) {
    if (enStatus.has(id) && enStatus.get(id) !== s) {
      problems.push(`"${id}": zh-CN is ${s} but en is ${enStatus.get(id)}`);
    }
  }

  // skills/ must be exactly what `build` would write
  const expected = buildFiles();
  for (const [rel, content] of expected) {
    const abs = join(SKILLS, rel);
    if (!existsSync(abs)) problems.push(`skills/${rel}: missing — run npm run manual:build`);
    // a checkout with autocrlf rewrites these to CRLF; compare the text,
    // not the line endings
    else if (readFileSync(abs, 'utf8').replace(/\r\n/g, '\n') !== content.replace(/\r\n/g, '\n')) problems.push(`skills/${rel}: stale — run npm run manual:build`);
  }
  if (existsSync(SKILLS)) {
    for (const f of readdirSync(SKILLS)) {
      if (f === 'index.json') continue;
      if (!expected.has(f)) problems.push(`skills/${f}: no source page — remove it or restore the page`);
    }
  }

  problems.push(...uiCheck());

  if (problems.length) {
    console.error(`manual:check — ${problems.length} problem(s)`);
    for (const p of problems) console.error('  - ' + p);
    process.exitCode = 1;
    return false;
  }
  console.log(`manual:check — ok (${zh.length} zh-CN pages, ${en.length} en pages, ${expected.size} skill files)`);
  return true;
}

// ---------------------------------------------------------------- build
function skillDoc(p) {
  const m = p.meta;
  const secs = sections(p.body);
  const title = (p.body.match(/^#\s+(.+)$/m)?.[1] ?? m.id).trim();
  const when = section(secs, 'when').split(/\r?\n\r?\n/)[0].replace(/\s+/g, ' ').trim();
  const steps = numberedList(section(secs, 'steps'));
  const params = tableRows(section(secs, 'params'));
  const traps = bullets(section(secs, 'traps'));
  const verify = verifyParts(section(secs, 'verify'));
  const summary = when.split(/(?<=[.。])\s*/)[0] || title;

  const lines = [];
  lines.push('---');
  lines.push(`name: ${m.id}`);
  lines.push(`description: ${plain(summary)}`);
  lines.push('---');
  lines.push('');
  lines.push(`# ${title}`);
  lines.push('');
  if (m.tool) lines.push(`**Tool:** \`${m.tool}\``);
  if (m.op || m.ops) lines.push(`**Op:** \`${(m.op || m.ops).replaceAll(',', '`, `')}\``);
  if (m.ui) lines.push(`**UI:** ${m.ui}`);
  if (m.ps) lines.push(`**Photoshop:** ${m.ps}`);
  lines.push('');
  if (when) {
    lines.push('## When');
    lines.push(when);
    lines.push('');
  }
  if (steps.length) {
    lines.push('## Steps');
    steps.forEach((s, i) => lines.push(`${i + 1}. ${s}`));
    lines.push('');
  }
  if (params.rows.length && params.header) {
    lines.push('## Parameters');
    lines.push('| ' + params.header.join(' | ') + ' |');
    lines.push('|' + params.header.map(() => '---').join('|') + '|');
    for (const r of params.rows) lines.push('| ' + r.join(' | ') + ' |');
    lines.push('');
  }
  if (traps.length) {
    lines.push('## Traps');
    for (const t of traps) lines.push(`- ${t}`);
    lines.push('');
  }
  if (verify.command) {
    lines.push('## Verify');
    lines.push('```');
    lines.push(verify.command);
    lines.push('```');
    if (verify.notes) {
      lines.push('');
      lines.push(verify.notes);
    }
    lines.push('');
  }
  return lines.join('\n');
}

function buildFiles() {
  const out = new Map();
  const en = pages('en');
  const index = [];
  for (const p of en) {
    if (p.meta.status !== 'done') continue;
    const m = p.meta;
    const secs = sections(p.body);
    const title = (p.body.match(/^#\s+(.+)$/m)?.[1] ?? m.id).trim();
    const when = section(secs, 'when').split(/\r?\n\r?\n/)[0].replace(/\s+/g, ' ').trim();
    out.set(`${m.id}.md`, skillDoc(p));
    index.push({
      id: m.id,
      title,
      kind: m.kind,
      family: m.family ?? null,
      op: opsOf(m),
      tool: m.tool ?? null,
      ui: m.ui ?? null,
      when: plain(when),
      verify: m.verify ?? null,
      file: `${m.id}.md`,
    });
  }
  index.sort((a, b) => a.id.localeCompare(b.id));
  out.set('index.json', JSON.stringify({ version: 1, generatedFrom: 'docs/manual/en', skills: index }, null, 2) + '\n');

  // PS translation index — a projection, never hand-written
  const psLines = ['# Photoshop to compo', '', '| compo page | Photoshop | id |', '|---|---|---|'];
  for (const s of index) {
    const page = en.find((p) => p.meta.id === s.id);
    const ps = (page?.meta.ps ?? '').split(/；差别|; the difference/)[0];
    psLines.push(`| ${s.title} | ${ps} | ${s.id} |`);
  }
  out.set('ps-index.md', psLines.join('\n') + '\n');
  return out;
}

function build() {
  const files = buildFiles();
  rmSync(SKILLS, { recursive: true, force: true });
  mkdirSync(SKILLS, { recursive: true });
  for (const [rel, content] of files) writeFileSync(join(SKILLS, rel), content, 'utf8');
  console.log(`manual:build — wrote ${files.size} file(s) to skills/`);
}

// ---------------------------------------------------------------- coverage
function coverage() {
  const zh = pages('zh-CN');
  const done = zh.filter((p) => p.meta.status === 'done');
  const caps = done.filter((p) => p.meta.kind === 'capability');
  const tasks = done.filter((p) => p.meta.kind === 'task');
  const byFamily = {};
  for (const f of Object.keys(FAMILIES)) byFamily[f] = 0;
  for (const p of caps) if (p.meta.family in byFamily) byFamily[p.meta.family]++;

  const coveredOps = new Set();
  for (const p of done) for (const op of opsOf(p.meta)) coveredOps.add(op);
  const coveredTools = new Set(done.map((p) => p.meta.tool).filter(Boolean));
  const missingOps = [...OPS].filter((o) => !coveredOps.has(o)).sort();
  const missingTools = [...TOOLS].filter((t) => !coveredTools.has(t)).sort();

  console.log('family                done/target');
  let sum = 0;
  let target = 0;
  for (const [f, n] of Object.entries(FAMILIES)) {
    const t = FAMILIES[f];
    sum += byFamily[f];
    target += t;
    console.log(`${f.padEnd(22)}${String(byFamily[f]).padStart(3)}/${t}`);
  }
  console.log(`${'TOTAL'.padEnd(22)}${String(sum).padStart(3)}/${target}`);
  console.log(`${'recipes'.padEnd(22)}${String(tasks.length).padStart(3)}/24`);
  console.log('');
  console.log(`ops covered      ${coveredOps.size}/${OPS.size}`);
  if (missingOps.length) console.log(`  missing: ${missingOps.join(', ')}`);
  console.log(`MCP tools covered ${[...TOOLS].filter((t) => coveredTools.has(t)).length}/${TOOLS.size}`);
  if (missingTools.length) console.log(`  missing: ${missingTools.join(', ')}`);
}

// ---------------------------------------------------------------- stubs
function stubs() {
  const zh = pages('zh-CN');
  const coveredOps = new Set();
  const coveredTools = new Set();
  for (const p of zh) {
    for (const op of opsOf(p.meta)) coveredOps.add(op);
    if (p.meta.tool) coveredTools.add(p.meta.tool);
  }
  const dir = join(MANUAL, 'zh-CN', 'capabilities');
  mkdirSync(dir, { recursive: true });
  let made = 0;
  const make = (id, field, value) => {
    const file = join(dir, `${id}.md`);
    if (existsSync(file)) return;
    const family = OP_FAMILY[value] ?? 'batch';
    const body = `---
id: ${id}
kind: capability
status: stub
family: ${family}
${field}: ${value}
ui: TODO
verify: TODO
---
# TODO: ${value}

## 什么时候用
TODO

## 三步上手
1. TODO

## 参数怎么选

## 常见坑

## 和 PS 的差别

## 验证
`;
    writeFileSync(file, body, 'utf8');
    made++;
  };
  for (const op of OPS) if (!coveredOps.has(op)) make(slug(op), 'op', op);
  for (const t of TOOLS) if (!coveredTools.has(t)) make(slug(t.replace(/^compo_/, '')), 'tool', t);
  console.log(`manual:stubs — created ${made} stub page(s) in docs/manual/zh-CN/capabilities/`);
}

// ---------------------------------------------------------------- main
const cmd = process.argv[2] ?? 'check';
if (cmd === 'build') build();
else if (cmd === 'check') check();
else if (cmd === 'coverage') coverage();
else if (cmd === 'ui') {
  const problems = uiCheck();
  if (problems.length) {
    console.error(`manual:ui — ${problems.length} problem(s)`);
    for (const p of problems) console.error('  - ' + p);
    process.exitCode = 1;
  } else console.log('manual:ui — every quoted UI label exists in the editor source');
}
else if (cmd === 'stubs') stubs();
else {
  console.error('usage: node scripts/manual.mjs <build|check|coverage|ui|stubs>');
  process.exitCode = 2;
}
