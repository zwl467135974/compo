#!/usr/bin/env node
// think-budget — a ZCode PreToolUse hook for the Bash tool (.zcode/config.json).
//
// It stops ONE kind of overthinking, the mechanical kind: starting the whole
// verification chain again on a working tree that has not changed since the
// last time it started. Everything else passes untouched, and so does
// everything when this script is unsure — a hook that fails open can never be
// the reason work stops.
//
//   allow : exit 0, no output
//   deny  : {"hookSpecificOutput":{"hookEventName":"PreToolUse",
//            "permissionDecision":"deny","permissionDecisionReason":"…"}}
//
// Opt out of one command with the marker RETRY=1 (a flaky run, a port that
// was busy). The state lives in the OS temp dir, keyed by project path.

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const pass = () => process.exit(0);
const deny = (reason) => {
  process.stdout.write(JSON.stringify({
    hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason },
  }));
  process.exit(0);
};

/** the hook's input: whatever stdin carries, within a moment */
const raw = await new Promise((resolve) => {
  let text = '';
  const timer = setTimeout(() => resolve(text), 2000);
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => { text += chunk; });
  process.stdin.on('end', () => { clearTimeout(timer); resolve(text); });
  process.stdin.on('error', () => { clearTimeout(timer); resolve(text); });
});

/** the Bash command, wherever the runner put it; null when there is none */
function commandOf(text) {
  let input = null;
  try { input = JSON.parse(text); } catch { /* not JSON — fall through to the raw scan */ }
  if (input && typeof input === 'object') {
    for (const holder of [input.tool_input, input.toolInput, input.tool_use?.input, input.toolUse?.input, input.input, input.parameters]) {
      if (holder && typeof holder === 'object' && typeof holder.command === 'string') return holder.command;
    }
  }
  const match = text.match(/"command"\s*:\s*"((?:[^"\\]|\\.)*)"/);
  if (!match) return null;
  try { return JSON.parse(`"${match[1]}"`); } catch { return null; }
}

/** the whole verification chain — what is worth not running twice */
const FULL_RUN = /\bnpm(?:\.cmd)?\s+(?:test|run\s+typecheck)\b/;

/** a content fingerprint of the working tree: tracked changes and untracked
 *  files, byte for byte. null when git cannot answer. */
function fingerprint(cwd) {
  const git = (...args) => {
    const r = spawnSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, windowsHide: true });
    return r.status === 0 ? r.stdout : null;
  };
  const status = git('status', '--porcelain=v1', '-z', '--untracked-files=all');
  const diff = git('diff', 'HEAD');
  if (status === null || diff === null) return null;
  const hash = createHash('sha1');
  hash.update(status);
  hash.update(diff);
  const entries = status.split('\0');
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (!entry) continue;
    const code = entry.slice(0, 2);
    const path = entry.slice(3);
    if (code[0] === 'R' || code[0] === 'C') i++; // a rename/copy carries the old name in the next slot
    if (code !== '??') continue; // tracked changes are covered by the diff above
    try {
      const abs = join(cwd, path);
      const size = statSync(abs).size;
      hash.update(path);
      // a big new asset is named by its size: hashing it would cost more than the run it saves
      hash.update(size > 8 * 1024 * 1024 ? `big:${size}` : readFileSync(abs));
    } catch {
      hash.update(`${path}:unreadable`);
    }
  }
  return hash.digest('hex');
}

try {
  const command = commandOf(raw);
  if (typeof command !== 'string' || !FULL_RUN.test(command)) pass();
  if (/\bRETRY=1\b/.test(command)) pass();

  const project = process.env.CLAUDE_PROJECT_DIR || process.env.ZCODE_PROJECT_DIR || process.cwd();
  const fp = fingerprint(project);
  if (!fp) pass();

  const key = createHash('sha1').update(project).digest('hex').slice(0, 16);
  const dir = join(tmpdir(), 'zcode-think-budget');
  const stateFile = join(dir, `${key}.json`);
  let state = null;
  try { state = existsSync(stateFile) ? JSON.parse(readFileSync(stateFile, 'utf8')) : null; } catch { state = null; }

  if (state && state.fp === fp && Date.now() - state.at < 6 * 60 * 60 * 1000) {
    const at = new Date(state.at).toTimeString().slice(0, 5);
    deny(
      `[think-budget] 工作树自 ${at} 那次全量验证开始以来没有任何改动（内容指纹相同），再跑一遍只会得到同样的结果。` +
      '改了什么就只跑它对应的那个测试文件（npx tsx test/<name>.test.ts）；全量 npm test 留到提交前跑一次。' +
      '上一次是偶发失败、确实要重试，在命令前加 RETRY=1。\n' +
      `The working tree is byte-identical to when the last full run started at ${at}, so the result cannot differ. ` +
      'Run the one test file for what you changed; save the full chain for the pre-commit run. ' +
      'If the last run failed for a transient reason, prefix the command with RETRY=1.',
    );
  }

  mkdirSync(dir, { recursive: true });
  writeFileSync(stateFile, JSON.stringify({ fp, at: Date.now(), command: command.slice(0, 200) }));
} catch {
  // never the reason work stops
}
pass();
