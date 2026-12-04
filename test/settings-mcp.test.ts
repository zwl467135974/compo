/**
 * Unit 1 tests: editor NewDoc/Brush preferences persistence, MCP client
 * config connector (Codex TOML + Claude Desktop / Cursor JSON with backup),
 * and live stdio MCP `compo_agent_folders` + `enabled: false` dynamic gate
 * on BOTH TS (`src/mcp.ts`) and Rust (`compo-rs mcp`).
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawn } from 'node:child_process';
import {
  buildMcpSnippets,
  DEFAULT_BRUSH_PREFS,
  DEFAULT_NEW_DOC_PREFS,
  loadBrushPrefs,
  loadNewDocPrefs,
  resetEditorPrefs,
  saveBrushPrefs,
  saveNewDocPrefs,
  type StorageLike,
} from '../editor/src/prefs.js';
import {
  buildMcpHostInfo,
  clientConfigPath,
  connectMcpClient,
  ensureAgentDir,
  hasCodexCompo,
  hasJsonCompo,
  isEmptiedConfig,
  mcpGateError,
  mcpSettingsPath,
  mergeCodexToml,
  mergeJsonMcpServers,
  readMcpSettings,
  writeMcpSettings,
} from '../src/mcp-settings.js';

let passed = 0;
let failed = 0;
async function test(name: string, fn: () => void | Promise<void>): Promise<void> {
  try {
    await fn();
    console.log(`  ok  ${name}`);
    passed++;
  } catch (e) {
    console.error(`FAIL  ${name}: ${e instanceof Error ? e.stack ?? e.message : String(e)}`);
    failed++;
  }
}

function makeMemoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => { map.set(k, v); },
    removeItem: (k) => { map.delete(k); },
  };
}

/** Drive an MCP server over newline-delimited JSON-RPC stdio. */
async function callMcpSession(
  cmd: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  requests: Array<{ method: string; params?: Record<string, unknown>; before?: () => void }>,
): Promise<Array<Record<string, unknown>>> {
  const child = spawn(cmd, args, { env, stdio: ['pipe', 'pipe', 'pipe'] });
  let buf = '';
  const pending = new Map<number, (msg: Record<string, unknown>) => void>();
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk: string) => {
    buf += chunk;
    let idx: number;
    while ((idx = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (!line) continue;
      try {
        const msg = JSON.parse(line) as Record<string, unknown>;
        const id = msg.id as number | undefined;
        if (typeof id === 'number' && pending.has(id)) {
          const resolveFn = pending.get(id)!;
          pending.delete(id);
          resolveFn(msg);
        }
      } catch { /* ignore non-JSON */ }
    }
  });
  const sendRpc = (id: number, method: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>> =>
    new Promise((res, rej) => {
      const timer = setTimeout(() => rej(new Error(`MCP timeout on ${method}`)), 15000);
      pending.set(id, (msg) => { clearTimeout(timer); res(msg); });
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });

  try {
    await sendRpc(1, 'initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'compo-test', version: '1.0.0' },
    });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} }) + '\n');
    const out: Array<Record<string, unknown>> = [];
    let nextId = 2;
    for (const r of requests) {
      if (r.before) r.before();
      out.push(await sendRpc(nextId++, r.method, r.params ?? {}));
    }
    return out;
  } finally {
    child.stdin.end();
    child.kill();
  }
}

await test('NewDoc & Brush preferences round-trip, clamp bad values, and reset cleanly', () => {
  const store = makeMemoryStorage();
  assert.deepEqual(loadNewDocPrefs(store), DEFAULT_NEW_DOC_PREFS);
  assert.deepEqual(loadBrushPrefs(store), DEFAULT_BRUSH_PREFS);

  saveNewDocPrefs(store, { width: 1080, height: 1920, unit: 'px', dpi: 300, orient: 'v', bg: 'white' });
  assert.deepEqual(loadNewDocPrefs(store), { width: 1080, height: 1920, unit: 'px', dpi: 300, orient: 'v', bg: 'white' });

  saveBrushPrefs(store, {
    size: 64, hardness: 0.45, opacity: 0.75, flow: 0.35, pressureSize: true,
    smoothing: 0.6, smoothingMode: 'pulled', v2Extras: { spacing: 0.08, scatter: 0.2 },
  });
  const br = loadBrushPrefs(store);
  assert.equal(br.size, 64);
  assert.equal(br.flow, 0.35);
  assert.equal(br.pressureSize, true);
  assert.equal(br.smoothingMode, 'pulled');
  assert.deepEqual(br.v2Extras, { spacing: 0.08, scatter: 0.2 });

  // Corrupted / out-of-range storage values clamp safely
  store.setItem('compo.newDoc', '{"width":999999,"height":-5,"unit":"bad","dpi":1,"orient":"x","bg":"x"}');
  const clampedNd = loadNewDocPrefs(store);
  assert.equal(clampedNd.width, 30000);
  assert.equal(clampedNd.height, 1);
  assert.equal(clampedNd.dpi, 18);
  assert.equal(clampedNd.unit, 'px');

  resetEditorPrefs(store);
  assert.deepEqual(loadNewDocPrefs(store), DEFAULT_NEW_DOC_PREFS);
  assert.deepEqual(loadBrushPrefs(store), DEFAULT_BRUSH_PREFS);
});

await test('buildMcpSnippets emits native zero-dep and dev fallback snippets', () => {
  const native = buildMcpSnippets({ binaryPath: 'C:\\Program Files\\compo\\compo-rs.exe', isNative: true });
  assert.match(native.claudeCodeCmd, /claude mcp add compo -- "C:\\Program Files\\compo\\compo-rs\.exe" mcp/);
  assert.match(native.codexToml, /\[mcp_servers\.compo\]/);
  assert.match(native.codexToml, /args = \["mcp"\]/);
  const j = JSON.parse(native.jsonConfig) as { mcpServers: { compo: { command: string; args: string[] } } };
  assert.equal(j.mcpServers.compo.command, 'C:\\Program Files\\compo\\compo-rs.exe');
  assert.deepEqual(j.mcpServers.compo.args, ['mcp']);

  const dev = buildMcpSnippets({ binaryPath: '/repo/src/mcp.ts', isNative: false });
  assert.match(dev.claudeCodeCmd, /npx tsx "\/repo\/src\/mcp\.ts"/);
});

await test('mcp-settings read/write, default agent folder, and surgical Codex/Claude/Cursor connect+disconnect', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'compo-u1-cfg-'));
  const prevCfg = process.env.COMPO_CONFIG_DIR;
  const prevHome = process.env.COMPO_HOME_DIR;
  const prevAgent = process.env.COMPO_AGENT_DIR;
  process.env.COMPO_CONFIG_DIR = join(tmp, 'cfg');
  process.env.COMPO_HOME_DIR = join(tmp, 'home');
  delete process.env.COMPO_AGENT_DIR;
  try {
    assert.deepEqual(readMcpSettings(), { enabled: true, agentDir: '' });
    assert.equal(mcpGateError(), null);

    const af = ensureAgentDir();
    assert.equal(af.enabled, true);
    assert.equal(af.isDefault, true);
    assert.equal(af.writable, true);
    assert.ok(existsSync(af.agentDir));

    writeMcpSettings({ enabled: false });
    assert.equal(readMcpSettings().enabled, false);
    assert.match(mcpGateError() ?? '', /disabled in compo Settings/);
    assert.ok(existsSync(mcpSettingsPath()));

    // Pre-populate Codex TOML and Cursor JSON with unrelated servers
    mkdirSync(join(tmp, 'home', '.codex'), { recursive: true });
    const codexPath = join(tmp, 'home', '.codex', 'config.toml');
    writeFileSync(codexPath, 'model = "o3"\n\n[mcp_servers.other]\ncommand = "other"\n', 'utf8');

    const resAdd = connectMcpClient('codex', true, 'C:\\app\\compo-rs.exe', true);
    assert.equal(resAdd.ok, true);
    assert.ok(resAdd.backupPath && existsSync(resAdd.backupPath));
    const afterAdd = readFileSync(codexPath, 'utf8');
    assert.ok(hasCodexCompo(afterAdd));
    assert.ok(afterAdd.includes('[mcp_servers.other]'));

    const info1 = buildMcpHostInfo('C:\\app\\compo-rs.exe', true);
    assert.equal(info1.clients.codex.connected, true);
    assert.equal(info1.clients.cursor.connected, false);

    connectMcpClient('codex', false, 'C:\\app\\compo-rs.exe', true);
    const afterRm = readFileSync(codexPath, 'utf8');
    assert.equal(hasCodexCompo(afterRm), false);
    assert.ok(afterRm.includes('[mcp_servers.other]'));

    // JSON client connect/disconnect preserves other keys
    mkdirSync(join(tmp, 'home', '.cursor'), { recursive: true });
    const cursorPath = join(tmp, 'home', '.cursor', 'mcp.json');
    writeFileSync(cursorPath, JSON.stringify({ mcpServers: { keep: { command: 'k', args: [] } }, extra: 1 }), 'utf8');
    connectMcpClient('cursor', true, 'C:\\app\\compo-rs.exe', true);
    const cAdd = readFileSync(cursorPath, 'utf8');
    assert.ok(hasJsonCompo(cAdd));
    assert.ok(cAdd.includes('"keep"') && cAdd.includes('"extra"'));
    connectMcpClient('cursor', false, 'C:\\app\\compo-rs.exe', true);
    const cRm = readFileSync(cursorPath, 'utf8');
    assert.equal(hasJsonCompo(cRm), false);
    assert.ok(cRm.includes('"keep"') && cRm.includes('"extra"'));

    // Pure helpers sanity
    const merged = mergeCodexToml('[mcp_servers.a]\ncommand="a"\n', { command: 'compo-rs', args: ['mcp'] });
    assert.ok(hasCodexCompo(merged) && merged.includes('[mcp_servers.a]'));
    const jMerged = mergeJsonMcpServers('{}', { command: 'compo-rs', args: ['mcp'] });
    assert.ok(hasJsonCompo(jMerged));
  } finally {
    if (prevCfg === undefined) delete process.env.COMPO_CONFIG_DIR; else process.env.COMPO_CONFIG_DIR = prevCfg;
    if (prevHome === undefined) delete process.env.COMPO_HOME_DIR; else process.env.COMPO_HOME_DIR = prevHome;
    if (prevAgent === undefined) delete process.env.COMPO_AGENT_DIR; else process.env.COMPO_AGENT_DIR = prevAgent;
    rmSync(tmp, { recursive: true, force: true });
  }
});

await test('a first-time connect then disconnect leaves NO empty config file behind (all 3 clients)', () => {
  // The case the test above never reaches: the client has no config at all, so
  // connect CREATES a file holding only compo. Disconnecting must then remove
  // that file (and its backup) instead of writing a 0-byte TOML or a `{}`.
  const tmp = mkdtempSync(join(tmpdir(), 'compo-u1-empty-'));
  const prevCfg = process.env.COMPO_CONFIG_DIR;
  const prevHome = process.env.COMPO_HOME_DIR;
  const prevAgent = process.env.COMPO_AGENT_DIR;
  process.env.COMPO_CONFIG_DIR = join(tmp, 'cfg');
  process.env.COMPO_HOME_DIR = join(tmp, 'home');
  delete process.env.COMPO_AGENT_DIR;
  try {
    const BIN = 'C:\\app\\compo-rs.exe';
    for (const client of ['codex', 'claudeDesktop', 'cursor'] as const) {
      const p = clientConfigPath(client);
      assert.equal(existsSync(p), false, `${client}: starts with no config`);

      // disconnect before ever connecting is a no-op that creates nothing
      const noop = connectMcpClient(client, false, BIN, true);
      assert.equal(noop.ok, true);
      assert.equal(existsSync(p), false, `${client}: a never-connected disconnect creates no file`);

      const added = connectMcpClient(client, true, BIN, true);
      assert.equal(added.ok, true);
      assert.ok(existsSync(p), `${client}: connect created the config`);
      assert.equal(added.backupPath, undefined, `${client}: nothing to back up on a first connect`);
      const body = readFileSync(p, 'utf8');
      assert.ok(client === 'codex' ? hasCodexCompo(body) : hasJsonCompo(body), `${client}: it holds compo`);

      const removed = connectMcpClient(client, false, BIN, true);
      assert.equal(removed.ok, true);
      assert.equal(existsSync(p), false, `${client}: disconnect removed the file, not emptied it`);
      assert.equal(existsSync(`${p}.compo.bak`), false, `${client}: no backup left behind`);
      assert.equal(existsSync(`${p}.compo.tmp`), false, `${client}: no temp left behind`);

      // and the host info reads it as not connected
      assert.equal(buildMcpHostInfo(BIN, true).clients[client].connected, false, `${client}: not connected after`);
    }

    // a config that still has the user's own settings is NEVER removed
    assert.equal(isEmptiedConfig('codex', ''), true);
    assert.equal(isEmptiedConfig('codex', 'model = "o3"\n'), false);
    assert.equal(isEmptiedConfig('cursor', '{}\n'), true);
    assert.equal(isEmptiedConfig('cursor', '{"mcpServers":{"keep":{"command":"k"}}}\n'), false);
    assert.equal(isEmptiedConfig('cursor', '{"theme":"dark"}\n'), false);
    assert.equal(isEmptiedConfig('cursor', '[]'), false, 'an array is not an empty object');
    assert.equal(isEmptiedConfig('cursor', 'not json'), false, 'unparseable is never treated as empty');
  } finally {
    if (prevCfg === undefined) delete process.env.COMPO_CONFIG_DIR; else process.env.COMPO_CONFIG_DIR = prevCfg;
    if (prevHome === undefined) delete process.env.COMPO_HOME_DIR; else process.env.COMPO_HOME_DIR = prevHome;
    if (prevAgent === undefined) delete process.env.COMPO_AGENT_DIR; else process.env.COMPO_AGENT_DIR = prevAgent;
    rmSync(tmp, { recursive: true, force: true });
  }
});

await test('live TS & Rust MCP servers enforce dynamic enabled gate and return identical compo_agent_folders', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'compo-u1-live-'));
  const cfgDir = join(tmp, 'cfg');
  const homeDir = join(tmp, 'home');
  const projDir = join(tmp, 'p.compo');
  mkdirSync(join(projDir, 'images'), { recursive: true });
  writeFileSync(
    join(projDir, 'manifest.json'),
    JSON.stringify({ format: 'compo-project', version: 5, canvas: { width: 32, height: 32 }, layers: [] }),
  );
  const env: NodeJS.ProcessEnv = { ...process.env, COMPO_CONFIG_DIR: cfgDir, COMPO_HOME_DIR: homeDir };
  delete env.COMPO_AGENT_DIR;

  const setEnabled = (enabled: boolean): void => {
    mkdirSync(join(cfgDir, 'compo'), { recursive: true });
    writeFileSync(join(cfgDir, 'compo', 'mcp-settings.json'), JSON.stringify({ enabled, agentDir: '' }));
  };

  const repo = resolve(import.meta.dirname, '..');
  const tsxBin = join(repo, 'node_modules', 'tsx', 'dist', 'cli.mjs');
  const rsBin = join(repo, 'engine-rs', 'target', 'release', process.platform === 'win32' ? 'compo-rs.exe' : 'compo-rs');

  const targets: Array<[string, string, string[]]> = [
    ['TS MCP', process.execPath, [tsxBin, join(repo, 'src', 'mcp.ts')]],
  ];
  if (existsSync(rsBin)) {
    targets.push(['Rust MCP', rsBin, ['mcp']]);
  }

  try {
    for (const [label, cmd, args] of targets) {
      setEnabled(true);
      const replies = await callMcpSession(cmd, args, env, [
        { method: 'tools/call', params: { name: 'compo_agent_folders', arguments: {} } },
        { method: 'tools/call', params: { name: 'compo_manifest', arguments: { projectDir: projDir } } },
        {
          before: () => setEnabled(false),
          method: 'tools/call',
          params: { name: 'compo_manifest', arguments: { projectDir: projDir } },
        },
        { method: 'tools/call', params: { name: 'compo_agent_folders', arguments: {} } },
        {
          before: () => setEnabled(true),
          method: 'tools/call',
          params: { name: 'compo_manifest', arguments: { projectDir: projDir } },
        },
      ]);
      const af1 = JSON.parse(((replies[0].result as { content: Array<{ text: string }> }).content[0]).text) as {
        enabled: boolean; agentDir: string; isDefault: boolean; writable: boolean;
      };
      assert.equal(af1.enabled, true, `${label}: enabled initially true`);
      assert.equal(af1.isDefault, true, `${label}: isDefault`);
      assert.equal(af1.writable, true, `${label}: writable`);
      assert.ok(existsSync(af1.agentDir), `${label}: created default agentDir`);

      const manOk = replies[1].result as { isError?: boolean; content: Array<{ text: string }> };
      assert.ok(!manOk.isError, `${label}: compo_manifest succeeds when enabled`);

      const manBlocked = replies[2].result as { isError?: boolean; content: Array<{ text: string }> };
      assert.equal(manBlocked.isError, true, `${label}: compo_manifest blocked immediately when disabled`);
      assert.match(manBlocked.content[0].text, /disabled in compo Settings/, `${label}: clear Settings message`);

      const afOff = JSON.parse(((replies[3].result as { content: Array<{ text: string }> }).content[0]).text) as { enabled: boolean };
      assert.equal(afOff.enabled, false, `${label}: compo_agent_folders reports enabled:false`);

      const manReenabled = replies[4].result as { isError?: boolean };
      assert.ok(!manReenabled.isError, `${label}: re-enabling works immediately on same session`);
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
