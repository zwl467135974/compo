#!/usr/bin/env node
/**
 * Scaffolds manual pages from the registry (scripts/manual/registry.mjs).
 *
 * The generated Markdown is a normal, hand-editable page: from the moment it
 * lands it is the source of truth, and `manual:check` guards it. The registry
 * exists so the first 60 pages can be authored as data instead of 120 files
 * by hand — it is a scaffold, not a build step.
 *
 *   node scripts/manual-scaffold.mjs           write pages that do not exist
 *   node scripts/manual-scaffold.mjs --force   rewrite every registry page
 */
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PAGES, TASKS } from './manual/registry.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const MANUAL = join(ROOT, 'docs', 'manual');
const FORCE = process.argv.includes('--force');

const H = {
  'zh-CN': {
    when: '什么时候用', steps: '三步上手', params: '参数怎么选',
    traps: '常见坑', fails: '常见失败', ps: '和 PS 的差别', verify: '验证',
    none: '无独立参数——用工具选项栏或菜单里的值。',
  },
  en: {
    when: 'When to use it', steps: 'Three steps', params: 'Parameters',
    traps: 'Traps', fails: 'Common failures', ps: 'Difference from Photoshop', verify: 'Verify',
    none: 'No standalone parameters — use the tool options bar or the menu value.',
  },
};

function page(e, lang, kind) {
  const zh = lang === 'zh-CN';
  const h = H[lang];
  const t = e.t[zh ? 0 : 1];
  const w = e.w[zh ? 0 : 1];
  const steps = e.s[zh ? 0 : 1];
  const traps = (kind === 'task' ? e.r : e.r)[zh ? 0 : 1];
  const ps = e.p[zh ? 0 : 1];

  const lines = [];
  lines.push('---');
  lines.push(`id: ${e.id}`);
  lines.push(`kind: ${kind}`);
  lines.push('status: done');
  lines.push(`family: ${e.f}`);
  if (e.o) lines.push(`op: ${e.o}`);
  if (e.os) lines.push(`ops: ${e.os.join(', ')}`);
  const tool = e.k ?? e.tool;
  if (tool) lines.push(`tool: ${tool}`);
  lines.push(`ui: ${e.u}`);
  lines.push(`verify: ${e.v}`);
  if (e.sc) lines.push(`scenario: ${e.sc}`);
  if (e.ex) lines.push(`expect: ${e.ex}`);
  lines.push(`ps: ${ps}`);
  lines.push('---');
  lines.push(`# ${t}`);
  lines.push('');
  lines.push(`## ${h.when}`);
  lines.push('');
  lines.push(w);
  lines.push('');
  lines.push(`## ${kind === 'task' ? (zh ? '步骤' : 'Steps') : h.steps}`);
  lines.push('');
  steps.forEach((s, i) => lines.push(`${i + 1}. ${s}`));
  lines.push('');

  if (kind === 'capability') {
    lines.push(`## ${h.params}`);
    lines.push('');
    if (e.pa) {
      const head = e.pa[zh ? 0 : 1];
      const rows = e.pa[zh ? 2 : 3];
      lines.push('| ' + head.join(' | ') + ' |');
      lines.push('|' + head.map(() => '---').join('|') + '|');
      for (const r of rows) lines.push('| ' + r.join(' | ') + ' |');
    } else {
      lines.push(h.none);
    }
    lines.push('');
  }

  lines.push(`## ${kind === 'task' ? h.fails : h.traps}`);
  lines.push('');
  for (const x of traps) lines.push(`- ${x}`);
  lines.push('');
  lines.push(`## ${h.ps}`);
  lines.push('');
  lines.push(ps);
  lines.push('');
  lines.push(`## ${h.verify}`);
  lines.push('');
  lines.push('```');
  lines.push(e.v);
  lines.push('```');
  lines.push('');
  return lines.join('\n');
}

function write(kind, items) {
  let made = 0;
  let skipped = 0;
  for (const e of items) {
    for (const lang of ['zh-CN', 'en']) {
      const dir = join(MANUAL, lang, kind === 'task' ? 'tasks' : 'capabilities');
      mkdirSync(dir, { recursive: true });
      const file = join(dir, `${e.id}.md`);
      if (existsSync(file) && !FORCE) {
        skipped++;
        continue;
      }
      writeFileSync(file, page(e, lang, kind), 'utf8');
      made++;
    }
  }
  console.log(`${kind}: ${made} written, ${skipped} kept (hand-authored)`);
}

write('capability', PAGES);
write('task', TASKS);
