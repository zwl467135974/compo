/**
 * rust-mcp-smoke — the R6 agent-surface gate. Drives compo-rs's MCP server
 * (the src/mcp.ts port) end to end over stdio JSON-RPC: initialize,
 * tools/list, then the mutating loop with the timeout-idempotency ledger —
 * a re-sent opId must replay, never double-apply — plus render/probe/validate.
 *
 * Run: node scripts/rust-mcp-smoke.mjs
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = resolve(fileURLToPath(new URL('..', import.meta.url)));
const RUST = join(repo, 'engine-rs', 'target', 'release', 'compo-rs.exe');
if (!existsSync(RUST)) {
  console.error('compo-rs.exe missing — cargo build --release first');
  process.exit(1);
}

const proc = spawn(RUST, ['mcp'], { stdio: ['pipe', 'pipe', 'pipe'] });
let pending = null; // { id, resolve }
let nextId = 1;
let buffer = '';
proc.stdout.on('data', (chunk) => {
  buffer += chunk.toString('utf8');
  let nl;
  while ((nl = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, nl);
    buffer = buffer.slice(nl + 1);
    if (!line.trim() || !pending) continue;
    try {
      const msg = JSON.parse(line);
      if (msg.id === pending.id) {
        const p = pending;
        pending = null;
        p.resolve(msg);
      }
    } catch { /* a partial line — keep waiting */ }
  }
});
proc.stderr.on('data', (c) => process.stderr.write(c));

const call = (method, params) => new Promise((res) => {
  const id = nextId++;
  pending = { id, resolve: res };
  proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
});
const tool = (name, args) => call('tools/call', { name, arguments: args });
const text = (r) => r.result?.content?.[0]?.text ?? '';

let pass = true;
const check = (name, ok, detail) => {
  if (ok) console.log(`  ok  ${name}`);
  else { console.error(`  FAIL ${name}: ${detail}`); pass = false; }
};

const init = await call('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'gate', version: '0' } });
check('initialize', init.result?.serverInfo?.name === 'compo', JSON.stringify(init).slice(0, 200));
proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');

const list = await call('tools/list', {});
const names = list.result?.tools?.map((t) => t.name) ?? [];
const want = ['compo_new', 'compo_manifest', 'compo_apply', 'compo_cut_subject', 'compo_render', 'compo_probe', 'compo_validate', 'compo_import_psd', 'compo_status'];
check('tools/list', want.every((w) => names.includes(w)), `got [${names}]`);

const T = mkdtempSync(join(tmpdir(), 'compo-mcp-'));
const r1 = await tool('compo_new', { projectDir: T, width: 64, height: 48, opId: 'op-new-1' });
check('compo_new', !r1.result?.isError, text(r1).slice(0, 200));
check('compo_new wrote manifest', existsSync(join(T, 'manifest.json')), 'manifest.json missing');

const ops = [
  { op: 'importImage', as: 'sq-src', fill: { width: 24, height: 24, background: '#ff0000' } },
  { op: 'addLayer', layer: { kind: 'image', name: 'sq', imageFile: 'images/sq-src.png', topLeft: { x: 8, y: 8 } } },
];
const a1 = await tool('compo_apply', { projectDir: T, ops, opId: 'op-apply-1' });
check('compo_apply', !a1.result?.isError, text(a1).slice(0, 200));
const manifestAfter1 = JSON.parse(readFileSync(join(T, 'manifest.json'), 'utf8'));
const layerCount1 = manifestAfter1.layers.length;

// the ledger contract: the SAME opId replays the recorded outcome — the
// layer count must not move (never double-applies)
const a2 = await tool('compo_apply', { projectDir: T, ops, opId: 'op-apply-1' });
const manifestAfter2 = JSON.parse(readFileSync(join(T, 'manifest.json'), 'utf8'));
check('opId replay does not double-apply', manifestAfter2.layers.length === layerCount1,
  `layers ${layerCount1} -> ${manifestAfter2.layers.length}`);

const st = await tool('compo_status', { opId: 'op-apply-1' });
check('compo_status answers "did it run"', /applied|ran|ok|done/i.test(text(st)), text(st).slice(0, 200));

const rd = await tool('compo_render', { projectDir: T, out: join(T, 'render.png') });
check('compo_render', !rd.result?.isError && existsSync(join(T, 'render.png')), text(rd).slice(0, 200));

const pb = await tool('compo_probe', { projectDir: T, points: [[16, 16], [60, 40]] });
const probeOut = JSON.parse(text(pb).replace(/^FAILED:.*/s, 'null') ?? 'null');
const px = probeOut?.points?.[0];
check('compo_probe reads the red square', px && px.r === 255 && px.g === 0 && px.b === 0 && px.a === 255, text(pb).slice(0, 200));

const va = await tool('compo_validate', { projectDir: T });
check('compo_validate clean', !va.result?.isError, text(va).slice(0, 200));

proc.stdin.end();
proc.kill();
console.log(pass ? '\nmcp smoke gate: PASS' : '\nmcp smoke gate: FAIL');
process.exit(pass ? 0 : 1);
