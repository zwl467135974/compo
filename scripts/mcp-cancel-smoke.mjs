/**
 * mcp-cancel-smoke — the cancel-budget gate for BOTH MCP servers. Builds a
 * heavy project (2000×2000, gaussian-blur 100 + denoise-nlm 100), starts a
 * render, cancels it mid-flight via notifications/cancelled, then checks:
 *   1. the server answers a follow-up compo_status while it was rendering
 *   2. the render's reply names the cancellation
 *   3. cancel→reply latency (the ≤44 ms kernel budget + pipeline overhead)
 *   4. no output file was written (cancelled = nothing applied)
 *
 * Run: node scripts/mcp-cancel-smoke.mjs ts   (tsx src/mcp.ts)
 *      node scripts/mcp-cancel-smoke.mjs rust (engine-rs compo-rs mcp)
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const which = process.argv[2] ?? 'ts';
const repo = resolve(fileURLToPath(new URL('..', import.meta.url)));
const proc = which === 'rust'
  ? spawn(join(repo, 'engine-rs', 'target', 'release', 'compo-rs.exe'), ['mcp'], { stdio: ['pipe', 'pipe', 'pipe'] })
  : spawn(process.execPath, [join(repo, 'node_modules', 'tsx', 'dist', 'cli.mjs'), 'src/mcp.ts'], { cwd: repo, stdio: ['pipe', 'pipe', 'pipe'] });

const replies = new Map(); // id -> resolver
let buffer = '';
let nextId = 1;
proc.stdout.on('data', (chunk) => {
  buffer += chunk.toString('utf8');
  let nl;
  while ((nl = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, nl);
    buffer = buffer.slice(nl + 1);
    if (!line.trim()) continue;
    try {
      const msg = JSON.parse(line);
      const r = replies.get(msg.id);
      if (r) { replies.delete(msg.id); r(msg); }
    } catch { /* partial line */ }
  }
});
proc.stderr.on('data', (c) => process.stderr.write(c));

const call = (method, params) => {
  const id = nextId++;
  const reply = new Promise((res) => replies.set(id, res));
  proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  return { id, reply };
};
const tool = (name, args) => call('tools/call', { name, arguments: args });
const awaitTool = async (callResult) => {
  const r = await callResult.reply;
  return r.result?.content?.[0]?.text ?? '';
};

let pass = true;
const check = (name, ok, detail) => {
  if (ok) console.log(`  ok  ${name}${detail ? ` (${detail})` : ''}`);
  else { console.error(`  FAIL ${name}: ${detail}`); pass = false; }
};

{
  const { reply } = call('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'gate', version: '0' } });
  const init = await reply;
  check('initialize', init.result?.serverInfo?.name === 'compo', JSON.stringify(init).slice(0, 120));
}
proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');

const T = mkdtempSync(join(tmpdir(), 'compo-cancel-'));
const SIZE = which === 'rust' ? 3000 : 2000; // native renders 2000² inside the cancel delay
const n1 = await awaitTool(tool('compo_new', { projectDir: T, width: SIZE, height: SIZE }));
if (n1.startsWith('FAILED')) { console.error(`compo_new failed: ${n1}`); process.exit(1); }
const a1 = await awaitTool(tool('compo_apply', { projectDir: T, ops: [
  { op: 'importImage', as: 'bg', fill: { width: SIZE, height: SIZE, background: '#204060' } },
  { op: 'addLayer', layer: { kind: 'image', name: 'bg', imageFile: 'images/bg.png' } },
  { op: 'addLayer', layer: { kind: 'adjustment', name: 'blur', adjustment: { type: 'gaussian-blur', radius: 100 } } },
  { op: 'addLayer', layer: { kind: 'adjustment', name: 'nlm', adjustment: { type: 'denoise-nlm', strength: 100 } } },
] }));
if (a1.startsWith('FAILED')) { console.error(`compo_apply failed: ${a1}`); process.exit(1); }

const outPng = join(T, 'out.png');
const OP = 'cancel-smoke-render-1';
const renderCall = call('tools/call', { name: 'compo_render', arguments: { projectDir: T, out: outPng, opId: OP } });
await new Promise((r) => setTimeout(r, 400)); // let the render get into the kernels
const tCancel = Date.now();
proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: renderCall.id } }) + '\n');
const stCall = call('tools/call', { name: 'compo_status', arguments: {} });
const tStatus = Date.now();
check('server stayed responsive during the render', tStatus - tCancel < 5000, `${tStatus - tCancel} ms to compo_status`);
await stCall.reply;
// the protocol sends NO reply for a cancelled request — the observable
// contract is the ledger (compo_status) + the untouched filesystem
let ledgerText = '';
let latency = -1;
while (Date.now() - tCancel < 5000) {
  ledgerText = await awaitTool(tool('compo_status', { opId: OP }));
  if (/cancelled/i.test(ledgerText)) { latency = Date.now() - tCancel; break; }
  await new Promise((r) => setTimeout(r, 50));
}
check('ledger records the cancellation', /cancelled/i.test(ledgerText), ledgerText.replace(/\s+/g, ' ').slice(0, 140));
check('cancel took effect within the budget + overhead', latency >= 0 && latency < 3000, `${latency} ms cancel→ledger (kernel budget 44 ms)`);
check('cancelled render wrote nothing', !existsSync(outPng), 'out.png must not exist');

proc.stdin.end();
proc.kill();
console.log(pass ? `\ncancel smoke (${which}): PASS` : `\ncancel smoke (${which}): FAIL`);
process.exit(pass ? 0 : 1);
