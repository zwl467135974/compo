/**
 * Agent-task regression — the D4 gate: a fixed set of tasks an agent actually
 * performs, driven through BOTH public surfaces (CLI subprocess + MCP server
 * subprocess), with assertions. Green means the agent loop
 * open → edit → verify → export keeps working.
 *
 *   npx tsx scripts/agent-regression.ts        (or: npm run agent-regression)
 *
 * Part A (CLI): new → apply(addLayer) → render → probe → export-psd → validate.
 * Part B (MCP): tool discovery, timeout idempotency (opId replay + status),
 *               edit → probe → render over stdio against the real server.
 */
import { spawnSync } from 'node:child_process';
import { createCanvas } from '@napi-rs/canvas';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

let failed = 0;
const ok = (cond: unknown, msg: string): void => {
  if (cond) console.log(`  ok  ${msg}`);
  else { failed++; console.error(`  FAIL ${msg}`); }
};

// a 8×8 solid red PNG, the layer asset both parts place
const RED_PNG = (() => {
  const cv = createCanvas(8, 8);
  const x = cv.getContext('2d');
  x.fillStyle = 'rgb(255,0,0)';
  x.fillRect(0, 0, 8, 8);
  return Buffer.from(cv.toDataURL('image/png').split(',')[1], 'base64');
})();

console.log('== Part A: CLI surface ==');
const work = mkdtempSync(join(tmpdir(), 'compo-agent-reg-'));
const proj = join(work, 'proj');
try {
  // Windows: npx is a .cmd — spawnSync needs the shell to resolve it
  const cli = (args: string[]): { status: number | null; out: string } => {
    const r = spawnSync(['tsx', 'src/cli.ts', ...args].join(' '), { encoding: 'utf8', shell: true, cwd: resolve('.') });
    return { status: r.status, out: (r.stdout ?? '') + (r.stderr ?? '') };
  };

  let r = cli(['new', proj, '--width', '64', '--height', '48']);
  ok(r.status === 0, `compo new (${r.out.trim().split('\n').pop()})`);

  const src = join(work, 'red.png');
  writeFileSync(src, RED_PNG);
  const opsPath = join(work, 'ops.json');
  writeFileSync(opsPath, JSON.stringify([{
    op: 'addLayer',
    layer: { id: 'bg', name: 'Red', kind: 'image', transform: { x: 0, y: 0, width: 64, height: 48 } },
    imageSource: src,
  }]));
  r = cli(['apply', proj, opsPath]);
  ok(r.status === 0, `compo apply addLayer (${r.out.trim().split('\n').pop()})`);

  const outPng = join(work, 'render.png');
  r = cli(['render', proj, '-o', outPng]);
  ok(r.status === 0 && statSync(outPng, { throwIfNoEntry: false })?.size! > 0, 'compo render writes a non-empty png');

  r = cli(['probe', proj, '--at', '3,3', '--at', '60,40']);
  ok(/"r":\s*255/.test(r.out) && /"g":\s*0/.test(r.out) && /"b":\s*0/.test(r.out), `probe reads the placed red (got: ${r.out.trim().split('\n').find(l => l.includes('255') ?? false) ?? r.out.slice(0, 80)})`);

  const outPsd = join(work, 'export.psd');
  r = cli(['export-psd', proj, '-o', outPsd]);
  const psdBytes = statSync(outPsd, { throwIfNoEntry: false }) && readFileSync(outPsd);
  ok(r.status === 0 && !!psdBytes && psdBytes.subarray(0, 4).toString('ascii') === '8BPS', 'export-psd writes a PSD (8BPS signature)');

  r = cli(['validate', proj]);
  ok(r.status === 0, 'compo validate passes');
} finally {
  rmSync(work, { recursive: true, force: true });
}

console.log('== Part B: MCP surface (real server subprocess) ==');
const work2 = mkdtempSync(join(tmpdir(), 'compo-agent-mcp-'));
let client: Client | undefined;
try {
  const transport = new StdioClientTransport({ command: 'npx', args: ['tsx', 'src/mcp.ts'], cwd: resolve('.') });
  client = new Client({ name: 'agent-regression', version: '0.0.0' });
  await client.connect(transport);

  const tools = await client.listTools();
  const names = tools.tools.map((t) => t.name);
  ok(names.includes('compo_apply') && names.includes('compo_probe') && names.includes('compo_status'), `tool discovery (${names.length} tools incl. compo_status)`);

  const proj2 = join(work2, 'proj');
  const call = (name: string, args: Record<string, unknown>) =>
    client!.callTool({ name, arguments: args }).then((res) => ({
      text: (res.content as Array<{ type: string; text?: string }>).map((c) => c.text ?? '').join(''),
      isError: res.isError === true,
    }));

  let res = await call('compo_new', { projectDir: proj2, width: 64, height: 48, opId: 'op-new' });
  ok(!res.isError, 'compo_new with opId');

  const src2 = join(work2, 'red.png');
  writeFileSync(src2, RED_PNG);
  const addOps = [{
    op: 'addLayer',
    layer: { id: 'bg', name: 'Red', kind: 'image', transform: { x: 0, y: 0, width: 64, height: 48 } },
    imageSource: src2,
  }];
  res = await call('compo_apply', { projectDir: proj2, ops: addOps, opId: 'op-apply' });
  ok(!res.isError, 'compo_apply addLayer with opId');

  // timeout idempotency: the same opId replays instead of executing again
  res = await call('compo_apply', { projectDir: proj2, ops: addOps, opId: 'op-apply' });
  ok(res.text.includes('REPLAYED (not re-executed)'), 're-sending the same opId REPLAYS, does not re-execute');

  res = await call('compo_status', { opId: 'op-apply' });
  ok(res.text.includes('"state": "done"') && res.text.includes('compo_apply'), 'compo_status reports the recorded op');

  // a manifest-level check that the replay really did not double-apply
  res = await call('compo_manifest', { projectDir: proj2 });
  const layerCount = (res.text.match(/"id"/g) ?? []).length;
  ok(layerCount === 1, `replayed apply did not add a second layer (layers with id: ${layerCount})`);

  res = await call('compo_probe', { projectDir: proj2, points: [[3, 3]] });
  ok(/"r":\s*255/.test(res.text) && /"g":\s*0/.test(res.text) && /"b":\s*0/.test(res.text), `compo_probe verifies the placed pixels (got: ${JSON.stringify(res.text).slice(0, 160)})`);

  const out2 = join(work2, 'render.png');
  res = await call('compo_render', { projectDir: proj2, out: out2, opId: 'op-render' });
  ok(!res.isError && statSync(out2, { throwIfNoEntry: false }) !== undefined, 'compo_render with opId writes the file');

  // failures surface as tool errors (isError) and land in the ledger as failed
  res = await call('compo_apply', { projectDir: proj2, ops: [{ op: 'removeLayer', id: 'no-such-layer' }], opId: 'op-bad' });
  ok(res.isError, 'a failing apply returns isError');
  res = await call('compo_status', { opId: 'op-bad' });
  ok(res.text.includes('"state": "failed"'), 'the failed op is in the ledger');
} finally {
  await client?.close().catch(() => {});
  rmSync(work2, { recursive: true, force: true });
}

console.log(failed === 0 ? '\nagent-regression: ALL GREEN' : `\nagent-regression: ${failed} FAILURE(S)`);
process.exit(failed === 0 ? 0 : 1);
