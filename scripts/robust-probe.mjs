/**
 * D3 robustness probe — wrong/odd file types through the EDITOR's real import
 * chain (picker path via the dev-only ?devfile= hook), headless Chromium over
 * the DevTools protocol. Per file it reports: imported / alert message /
 * silent, console errors, and whether the page survived.
 *
 *   npx tsx scripts/robust-probe.mjs        (starts its own vite + chromium)
 *
 * Graceful = no crash + a clear message (alert) or a real import. The real
 * odd files come from D:\PSD缩略图测试; nasties (empty / truncated / lying
 * extensions) are synthesized into tmp/robust/.
 */
import { spawn } from 'node:child_process';
import { appendFileSync, copyFileSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';

const CHROME = `${process.env.LOCALAPPDATA}\\ms-playwright\\chromium-1208\\chrome-win64\\chrome.exe`;
// a leftover chromium from an earlier probe keeps its debug port — pick a free one
const PORT = 9334 + (process.pid % 500);
const STAGE = 'tmp/robust';
const REAL_DIR = 'D:\\PSD缩略图测试';
const LOG = 'tmp/robust-probe.log';
mkdirSync('tmp', { recursive: true });
writeFileSync(LOG, '');
const log = (s) => { appendFileSync(LOG, `${s}\n`); console.log(s); };

// ---- stage the files (repo-relative, the dev API is jailed to the repo) ----
rmSync(STAGE, { recursive: true, force: true });
mkdirSync(STAGE, { recursive: true });
const staged = [];
const stage = (src, name) => { copyFileSync(src, `${STAGE}/${name}`); staged.push(name); };
stage(`${REAL_DIR}\\RAW_NIKON_D90.NEF`, 'raw.nef');
stage(`${REAL_DIR}\\RAW_LEICA_M8.DNG`, 'raw.dng');
stage(`${REAL_DIR}\\cloud-rain-alt.svg`, 'icon.svg');
stage(`${REAL_DIR}\\screenshot-20260920-135023.png`, 'shot.png');
stage(`${REAL_DIR}\\15c1d04c3c2523c6462b9adcf921ed45.mp4`, 'video.mp4');
// nasties
writeFileSync(`${STAGE}/empty.png`, new Uint8Array(0)); staged.push('empty.png');
writeFileSync(`${STAGE}/fake.png`, Buffer.from('this is not a png at all, just text bytes')); staged.push('fake.png');
writeFileSync(`${STAGE}/noext`, Buffer.from('no extension, wrong content')); staged.push('noext');
const bigPsd = readFileSync(`${REAL_DIR}\\我超勇猛-物料五图横版-1920x1080px-.psb`);
writeFileSync(`${STAGE}/truncated.psb`, bigPsd.subarray(0, 2048)); staged.push('truncated.psb');
// a real 1×1 GIF: the MIME map now accepts it, the browser decodes it
writeFileSync(`${STAGE}/dot.gif`, Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64')); staged.push('dot.gif');

// ---- vite dev server (reuse one already listening — a leftover from an
// earlier run owns port 1421 and strictPort makes our spawn exit) ----
const up = async () => { try { const r = await fetch('http://localhost:1421/', { signal: AbortSignal.timeout(2000) }); return r.ok; } catch { return false; } };
let vite = null;
if (!(await up())) {
  vite = spawn('npx', ['vite', '-c', 'editor/vite.config.ts'], { shell: true, stdio: 'ignore' });
  for (let i = 0; i < 100; i++) { if (await up()) break; await sleep(200); }
}
if (!(await up())) { console.error('vite never came up'); vite?.kill(); process.exit(1); }
log(`vite up (${vite ? 'spawned' : 'reused'})`);

// ---- chromium ----
const PROFILE = `tmp/chrome-robust-${Date.now()}`;
const chrome = spawn(CHROME, [
  `--remote-debugging-port=${PORT}`, `--user-data-dir=${PROFILE}`, '--no-sandbox',
  '--disable-dev-tools-usage', '--no-first-run', '--no-default-browser-check', '--headless=new', 'about:blank',
], { stdio: 'ignore' });
let target = null;
for (let i = 0; i < 100; i++) {
  try { const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json(); target = list.find((t) => t.type === 'page'); if (target) break; } catch { /* boot */ }
  await sleep(200);
}
if (!target) { console.error('chrome never came up'); chrome.kill(); vite.kill(); process.exit(1); }
log('chrome up');

const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
let seq = 0;
const pending = new Map();
let dialogMessage = null;
const consoleErrors = [];
ws.onmessage = (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); return; }
  if (m.method === 'Page.javascriptDialogOpening') {
    dialogMessage = m.params.message;
    ws.send(JSON.stringify({ id: ++seq, method: 'Page.handleDialog', params: { accept: true } }));
  }
  if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') {
    consoleErrors.push(m.params.args.map((a) => a.value ?? a.description ?? '').join(' ').slice(0, 160));
  }
};
// a reply can be lost when the page navigates mid-evaluate — without this
// timeout the very first poll after navigate() hangs the whole probe
const send = (method, params = {}) => new Promise((res, rej) => {
  const id = ++seq;
  const timer = setTimeout(() => { pending.delete(id); rej(new Error(`${method}: reply timeout`)); }, 15000);
  pending.set(id, (m) => { clearTimeout(timer); m.error ? rej(new Error(`${method}: ${m.error.message}`)) : res(m.result); });
  ws.send(JSON.stringify({ id, method, params }));
});
const evaluate = async (expression) => {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) return undefined;
  return r.result.value;
};
await send('Page.enable');
await send('Runtime.enable');

const URL = (f) => `http://localhost:1421/?devfile=${encodeURIComponent(`${STAGE}/${f}`)}`;
const results = [];
for (const f of staged) {
  dialogMessage = null;
  consoleErrors.length = 0;
  await send('Page.navigate', { url: URL(f) });
  // boot, then trigger the import the way a user does — the devfile hook
  // lives inside pickImportFiles, which runs when the import entry is clicked
  let layers = 0;
  const t0 = Date.now();
  while (Date.now() - t0 < 30000) {
    if (await evaluate('!!window.__compo && document.readyState === "complete"').catch(() => false)) break;
    await sleep(250);
  }
  await evaluate('const b = document.getElementById("wc-import"); b && b.click(); true').catch(() => undefined);
  // settle when a layer appears, an alert fires, or 30s pass (NEF/DNG decode
  // is wasm — slow, but not half a minute slow)
  while (Date.now() - t0 < 30000) {
    layers = await evaluate('window.__compo ? __compo.state.layerCount : -1').catch(() => -1);
    if (layers > 0 || dialogMessage) break;
    await sleep(250);
  }
  // while a JS dialog is up chrome blocks every other CDP command, so an
  // evaluate-based liveness probe races the auto-accept — the fact that the
  // NEXT file navigates and boots is itself the liveness evidence; a final
  // check after the loop covers the last file
  const alive = dialogMessage ? 'post' : await evaluate('1 + 1').catch(() => null);
  const outcome = dialogMessage ? 'alert' : layers > 0 ? 'imported' : 'silent';
  results.push({ file: f, outcome, layers, alive, dialog: dialogMessage, errors: [...new Set(consoleErrors)].slice(0, 3) });
  log(`${f.padEnd(16)} ${outcome.padEnd(9)} layers=${layers} alive=${alive}${dialogMessage ? ` dialog="${dialogMessage.slice(0, 90)}"` : ''}${consoleErrors.length ? ` errors=${consoleErrors.length}` : ''}`);
}
const finalAlive = await send('Page.navigate', { url: 'about:blank' }).then(() => evaluate('1 + 1')).catch(() => null);
for (const r of results) {
  if (r.alive === 'post') r.alive = finalAlive === 2 ? 2 : 'dead';
  else if (r.alive !== 2 && r.alive !== 'dead') r.alive = finalAlive === 2 ? r.alive : 'dead';
}

rmSync(PROFILE, { recursive: true, force: true });
// Windows: kill the process TREE (chrome children hold the debug port)
spawn('taskkill', ['/PID', String(chrome.pid), '/T', '/F'], { stdio: 'ignore' });
if (vite) spawn('taskkill', ['/PID', String(vite.pid), '/T', '/F'], { stdio: 'ignore' });

// graceful = imported, OR a clear alert with the page still alive (the
// console error beside an alert is showError's own log — expected)
const bad = results.filter((r) => r.alive !== 2 || r.outcome === 'silent');
console.log('\n=== summary ===');
for (const r of results) console.log(`${r.file.padEnd(16)} ${r.outcome.padEnd(9)} alive=${r.alive} ${r.dialog ? `"${r.dialog.slice(0, 70)}"` : ''} ${r.errors.length ? `errors: ${r.errors[0]}` : ''}`);
console.log(bad.length === 0 ? 'robust-probe: ALL GRACEFUL' : `robust-probe: ${bad.length} file(s) need attention`);
process.exit(bad.length === 0 ? 0 : 1);
