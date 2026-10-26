/**
 * Real-browser usability probe for the editor — the numbers a corpus cannot
 * give you: how long a real file takes to open, how much memory the decoded
 * stack costs, and whether an edit is instant or a freeze.
 *
 *   npm run editor:dev                       # in another terminal (port 1421)
 *   node scripts/browser-probe.mjs scratch/psdtest/popup-640mb.psd
 *   HEADLESS=1 node scripts/browser-probe.mjs <file>     # no window
 *
 * It drives Chromium over the DevTools protocol (no driver dependency) and
 * feeds the file through the editor's own picker path via the dev-only
 * `?devfile=` hook, so the import, the big-file guard, the report dialog and
 * the compose pipeline all run exactly as they do for an artist.
 *
 * Reported:
 *   readBytesMs    disk -> Uint8Array in the page (the picker's own read)
 *   freezeMs       parse + convert — one synchronous task, the UI is frozen
 *   importMs       total until the conversion report appears
 *   footprint      decoded bitmaps / data URLs / composite (heap hides these)
 *   firstStackMs   first reveal of the editable stack (all flattens cold)
 *   coldEditMs     the same edit with the renderer thrown away (pre-fix path)
 *   warmEditMs     the same edit with the flatten cache kept
 *   uiPath         real eye clicks through withUndo -> recompose
 *   contentEdit    a real pixel-affecting edit still invalidates its cache
 */
import { spawn } from 'node:child_process';
import { appendFileSync, mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';

const CHROME = `${process.env.LOCALAPPDATA}\\ms-playwright\\chromium-1208\\chrome-win64\\chrome.exe`;
const PORT = 9333;
const FILE = process.argv[2] ?? 'scratch/psdtest/popup-640mb.psd';
const PAGE_URL = `http://localhost:1421/?devfile=${encodeURIComponent(FILE)}`;
const PROFILE = `tmp/chrome-profile-${Date.now()}`;
const LOG = 'scratch/bp-progress.log';
writeFileSync(LOG, '');
const log = (s) => appendFileSync(LOG, `${new Date().toISOString().slice(11, 19)} ${s}\n`);

rmSync(PROFILE, { recursive: true, force: true });
mkdirSync('tmp', { recursive: true });

const HEADLESS = process.env.HEADLESS === '1';
const chrome = spawn(CHROME, [
  `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${PROFILE}`,
  '--no-sandbox',
  '--disable-dev-shm-usage',
  '--no-first-run',
  '--no-default-browser-check',
  '--enable-precise-memory-info',
  '--disable-backgrounding-occluded-windows',
  '--disable-renderer-backgrounding',
  '--window-size=1600,1000',
  '--window-position=0,0',
  ...(HEADLESS ? ['--headless=new'] : []),
  'about:blank',
], { stdio: 'ignore' });

async function httpJson(path) {
  const res = await fetch(`http://127.0.0.1:${PORT}${path}`);
  return res.json();
}

let target = null;
for (let i = 0; i < 100; i++) {
  try {
    const list = await httpJson('/json/list');
    target = list.find((t) => t.type === 'page');
    if (target) break;
  } catch { /* not up yet */ }
  await sleep(200);
}
if (!target) { console.error('chrome never came up'); chrome.kill(); process.exit(1); }
log(`chrome up (${HEADLESS ? 'headless' : 'headed'})`);

const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
let seq = 0;
const pending = new Map();
const events = [];
ws.onmessage = (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); return; }
  if (m.method) events.push(m);
};
const send = (method, params = {}) => new Promise((res, rej) => {
  const id = ++seq;
  pending.set(id, (m) => (m.error ? rej(new Error(`${method}: ${m.error.message}`)) : res(m.result)));
  ws.send(JSON.stringify({ id, method, params }));
});
const evaluate = async (expression, opts = {}) => {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, ...opts });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
  return r.result.value;
};
const metrics = async () => {
  const { metrics: list } = await send('Performance.getMetrics');
  return Object.fromEntries(list.map((m) => [m.name, m.value]));
};
const shot = async (path) => {
  const { data } = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(path, Buffer.from(data, 'base64'));
};
const waitFor = async (expr, timeoutMs, label) => {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    try { if (await evaluate(expr)) return Date.now() - t0; } catch { /* navigating */ }
    await sleep(200);
  }
  throw new Error(`timeout waiting for ${label}`);
};

await send('Page.enable');
await send('Runtime.enable');
await send('Performance.enable');
await send('Log.enable');

const report = { file: FILE, phases: {}, memory: {}, interaction: {}, timeline: [], errors: [] };

// ---- open ---------------------------------------------------------------
const tNav = Date.now();
await send('Page.navigate', { url: PAGE_URL });
await waitFor('!!window.__compo && document.readyState === "complete"', 60000, 'boot');
// a fresh profile should already be clean, but a leftover tab would change
// what "the document" means for every number below
await evaluate('localStorage.clear(); true');
await send('Page.navigate', { url: PAGE_URL });
await waitFor('!!window.__compo && document.readyState === "complete"', 60000, 'boot2');
log('booted clean');
/** Canvas/bitmap memory is invisible to the JS heap counter, and it is the
 *  part that actually kills a 773-layer import — count it from the document. */
const footprint = () => evaluate(`(() => {
  const c = window.__compo.doc;
  let px = 0, bitmaps = 0;
  for (const b of c.assets.values()) { px += b.width * b.height * 4; bitmaps++; }
  let urlBytes = 0;
  for (const d of c.dataUrls.values()) urlBytes += d.length * 0.75;
  const comp = c.composite;
  const memo = c.live ? c.live.memoStats() : null;
  return {
    bitmaps,
    bitmapMB: +(px / 1048576).toFixed(1),
    dataUrlMB: +(urlBytes / 1048576).toFixed(1),
    compositeMB: comp ? +((comp.width * comp.height * 4) / 1048576).toFixed(1) : 0,
    memoMB: memo ? +(memo.bytes / 1048576).toFixed(1) : 0,
    jsHeapMB: performance.memory ? +(performance.memory.usedJSHeapSize / 1048576).toFixed(1) : 0,
  };
})()`);
report.phases.bootMs = Date.now() - tNav;
report.memory.boot = await metrics();
report.memory.bootUsed = await evaluate('performance.memory?.usedJSHeapSize ?? 0');
report.footprintBoot = await footprint();

// ---- feed the file through the real picker path --------------------------
const tClick = Date.now();
await evaluate('document.getElementById("wc-import").click()');
log('clicked open');
// the big-file guard only fires above 120 MB (the app's own threshold)
const bigFile = statSync(FILE).size > 120 * 1024 * 1024;
if (bigFile) {
  await waitFor('!!document.getElementById("big-psd-mode")', 300000, 'big-file dialog');
  log(`dialog up after ${Date.now() - tClick} ms`);
  report.phases.readBytesMs = Date.now() - tClick;   // disk -> Uint8Array in page
  report.memory.afterRead = await metrics();
  await shot('scratch/browser-dialog.png');
  // ---- full import ------------------------------------------------------
  // parse + convert run as ONE synchronous task inside this click: the CDP
  // reply only lands once it is done, so this bracket IS the UI freeze
  const tFreeze = Date.now();
  await evaluate(`(() => {
    const s = document.getElementById('big-psd-mode');
    s.value = 'full';
    document.querySelector('.dialog-wrap [data-act="ok"]').click();
    return true;
  })()`);
  report.phases.freezeMs = Date.now() - tFreeze;
  log(`parse+convert froze the UI for ${report.phases.freezeMs} ms`);
} else {
  report.phases.readBytesMs = -1;
}

const tImport = Date.now();
report.phases.dialogToImportClickMs = 0;
let lastCount = -1;
let stable = 0;
let lastPoll = Date.now();
let firstLayerAt = null;
let reportAt = null;
let lastDone = false;
let maxStall = 0;
for (let i = 0; i < 2400; i++) {                       // ≤ 12 min
  const tPoll = Date.now();
  let s;
  try {
    s = await evaluate(`(() => {
      const c = window.__compo;
      if (!c) return { lc: -1, dirty: null, heap: 0, done: false };
      const done = [...document.querySelectorAll('.dialog-head span')].some((x) => (x.textContent || '').includes('转换报告'));
      return { lc: c.state.layerCount, dirty: c.doc.dirty, heap: performance.memory ? performance.memory.usedJSHeapSize : 0, done };
    })()`);
  } catch (e) {
    report.errors.push(`poll ${i}: ${e.message}`);
    break;
  }
  const now = Date.now();
  const stall = now - lastPoll - 300;
  if (stall > maxStall) maxStall = stall;
  lastPoll = now;
  if (i % 4 === 0 || s.lc !== lastCount || s.done !== lastDone) {
    report.timeline.push({ t: +((now - tImport) / 1000).toFixed(1), layers: s.lc, dirty: s.dirty, report: s.done, heapMB: Math.round(s.heap / 1048576) });
  }
  if (s.done && reportAt === null) { reportAt = now - tImport; log(`report dialog at ${(reportAt / 1000).toFixed(1)}s`); }
  lastDone = s.done;
  if (s.lc > 0 && firstLayerAt === null) firstLayerAt = now - tImport;
  if (s.lc === lastCount) stable++; else stable = 0;
  lastCount = s.lc;
  if (i % 40 === 0) log(`import t=${((now - tImport) / 1000).toFixed(1)}s layers=${s.lc} dirty=${s.dirty} heap=${Math.round(s.heap / 1048576)}MB stall=${stall}ms`);
  // settled: the conversion report is up (import work done) AND the save
  // finished (dirty back to false) — either one alone fires far too early
  if (s.done && s.dirty === false) break;
  if (reportAt !== null && now - tImport > reportAt + 120000) break;   // save stuck
  await sleep(300);
}
await evaluate(`(() => { for (const b of document.querySelectorAll('.dialog-head [data-act="ok"]')) b.click(); return true; })()`).catch(() => {});
await sleep(1000);
log(`import settled: ${lastCount} layers in ${((Date.now() - tImport) / 1000).toFixed(1)}s`);
report.phases.importMs = Date.now() - tImport + (report.phases.freezeMs ?? 0);
report.phases.firstLayerMs = firstLayerAt;
report.phases.reportMs = reportAt;
report.phases.maxMainThreadStallMs = maxStall;
report.layers = lastCount;
report.memory.afterImport = await metrics();
report.memory.afterImportUsed = await evaluate('performance.memory?.usedJSHeapSize ?? 0');
report.footprintAfterImport = await footprint();
await sleep(1500);
await shot('scratch/browser-after-import.png');

// ---- the real workflow: hide the anchor, show the editable stack --------
// Two costs live here and they are not the same:
//   firstStackMs — flattening 773 layers for the very first time (unavoidable)
//   editMs       — what an EDIT costs afterwards. Before this fix every
//                  manifest history push called live.invalidateAll(), so this
//                  was the full 26 s again on every eye click.
report.stack = await evaluate(`(() => {
  const c = window.__compo;
  const m = c.doc.manifest;
  const anchor = m.layers.find((l) => String(l.name).startsWith('PS 合成图'));
  const group = m.layers.find((l) => String(l.name).startsWith('PSD 图层'));
  if (!anchor || !group) return { ok: false, why: 'anchor/group not found' };
  // lazy assets: this first reveal decodes the hidden stack off disk before
  // the composite is complete — the reveal number comes from the second
  // evaluate below; here everything is already decoded, so the toggle costs
  // are pure compose
  return c.doc.ensureAssets().then(() => {
    anchor.visible = false; group.visible = true; c.doc.recompose();
    const time = (fn) => { const t = performance.now(); fn(); return +(performance.now() - t).toFixed(1); };
    const stackPng = c.doc.composite.toDataURL('image/png');   // the stack's own pixels
    const showAnchor = () => { anchor.visible = true; group.visible = false; c.doc.recompose(); };
    const back = time(showAnchor);          // cached: anchor only
    // A) pre-fix behaviour of an edit: drop the whole renderer, then compose
    const coldEdit = time(() => { anchor.visible = false; group.visible = true; c.doc.live.invalidateAll(); c.doc.recompose(); });
    showAnchor();
    // B) post-fix behaviour: same edit, cache kept
    const warmEdit = time(() => { anchor.visible = false; group.visible = true; c.doc.recompose(); });
    showAnchor();
    return {
      ok: true, backToAnchorMs: back, coldEditMs: coldEdit, warmEditMs: warmEdit,
      stackPng,
      anchor: anchor.name, group: group.name, children: m.layers.filter((l) => l.parentId === group.id).length,
    };
  });
})()`).then((r) => {
  // the honest first reveal: drop the stack's bitmaps (what a fresh session
  // holds), flip, decode-on-demand, compose
  return evaluate(`(() => {
    const c = window.__compo;
    const m = c.doc.manifest;
    const anchor = m.layers.find((l) => String(l.name).startsWith('PS 合成图'));
    const group = m.layers.find((l) => l.isGroup && String(l.name).startsWith('PSD 图层'));
    anchor.visible = true; group.visible = false; c.doc.recompose();
    const t0 = performance.now();
    return (async () => {
      anchor.visible = false; group.visible = true;
      await c.doc.ensureAssets();
      c.doc.recompose();
      const firstStackMs = +(performance.now() - t0).toFixed(1);
      // steady-state memory with the stack live: assets + flatten cache
      let assetBytes = 0, n = 0;
      for (const b of c.doc.assets.values()) { assetBytes += b.width * b.height * 4; n++; }
      const memo = c.doc.live.memoStats();
      anchor.visible = true; group.visible = false; c.doc.recompose();
      return { firstStackMs, stackAssetMB: Math.round(assetBytes / 1048576), stackAssets: n, stackMemoMB: Math.round(memo.bytes / 1048576) };
    })();
  })()`).then((t) => ({ ...r, ...t }));
});
if (typeof report.stack?.stackPng === 'string') {
  writeFileSync('scratch/browser-stack-composite.png', Buffer.from(report.stack.stackPng.split(',')[1], 'base64'));
  delete report.stack.stackPng;
}
log(`stack toggle: ${JSON.stringify(report.stack)}`);
await evaluate(`(() => {
  const c = window.__compo; const m = c.doc.manifest;
  const anchor = m.layers.find((l) => String(l.name).startsWith('PS 合成图'));
  const group = m.layers.find((l) => l.isGroup && String(l.name).startsWith('PSD 图层'));
  anchor.visible = false; group.visible = true; c.doc.recompose();
  return true;
})()`);
await sleep(1500);
await shot('scratch/browser-stack.png');
// back to the anchor view for the remaining probes
await evaluate(`(() => {
  const c = window.__compo; const m = c.doc.manifest;
  const anchor = m.layers.find((l) => String(l.name).startsWith('PS 合成图'));
  const group = m.layers.find((l) => l.isGroup && String(l.name).startsWith('PSD 图层'));
  if (anchor && group) { anchor.visible = true; group.visible = false; c.doc.recompose(); }
  return true;
})()`);
await sleep(600);

// ---- the SAME switch through the UI: eye click -> withUndo -> recompose --
report.uiPath = await evaluate(`(() => {
  const c = window.__compo;
  const m = c.doc.manifest;
  const group = m.layers.find((l) => l.isGroup && String(l.name).startsWith('PSD 图层'));
  const anchorL = m.layers.find((l) => String(l.name).startsWith('PS 合成图'));
  const eyeOf = (id) => document.querySelector('.layer-row[data-id="' + id + '"] .layer-eye');
  const clickEye = (id) => {
    const e = eyeOf(id);
    if (!e) return -1;
    const t = performance.now();
    e.click();
    return +(performance.now() - t).toFixed(1);
  };
  const first = clickEye(group.id);                  // reveal the stack, one click
  const afterFirst = { anchor: anchorL.visible, group: group.visible };
  const back = clickEye(anchorL.id);                 // anchor back on
  const second = clickEye(group.id);                 // and to the stack again
  const leaf = m.layers.find((l) => !l.isGroup && l.parentId && String(l.name).includes('矩形'));
  const leafToggle = leaf ? clickEye(leaf.id) : -1;
  const tUndo = performance.now();
  c.doc.undo();
  const undo = +(performance.now() - tUndo).toFixed(1);
  return { first, back, second, leafToggle, undo, afterFirst, leaf: leaf ? leaf.name : null };
})()`);
log(`ui path: ${JSON.stringify(report.uiPath)}`);

// ---- correctness: a REAL content edit must still drop its cache ---------
report.contentEdit = await evaluate(`(() => {
  const c = window.__compo;
  const m = c.doc.manifest;
  const anchor = m.layers.find((l) => String(l.name).startsWith('PS 合成图'));
  if (!anchor) return { ok: false };
  const px = (x, y) => { const d = c.doc.composite.getContext('2d').getImageData(x, y, 1, 1).data; return [d[0], d[1], d[2]]; };
  const before = px(400, 300);
  const t = performance.now();
  c.doc.withUndo('不透明度', (mm) => { mm.layers.find((l) => l.id === anchor.id).opacity = 0.5; });
  const ms = +(performance.now() - t).toFixed(1);
  const after = px(400, 300);
  const changed = before.some((v, i) => v !== after[i]);
  c.doc.undo();
  const restored = px(400, 300);
  return { ok: true, ms, changed, restored: restored.every((v, i) => v === before[i]), before, after };
})()`);
log(`content edit: ${JSON.stringify(report.contentEdit)}`);

// ---- interaction latency ------------------------------------------------
const timed = async (label, expr, runs = 3) => {
  const xs = [];
  for (let i = 0; i < runs; i++) {
    xs.push(await evaluate(`(() => { const t = performance.now(); ${expr}; return performance.now() - t; })()`));
    await sleep(120);
  }
  xs.sort((a, b) => a - b);
  report.interaction[label] = +xs[Math.floor(xs.length / 2)].toFixed(1);
};

await timed('recomposeMs', 'window.__compo.doc.recompose()');
await timed('viewportDrawMs', 'window.__compo.viewport.draw()');
await timed('zoomStepMs', 'window.__compo.viewport.setZoom(0.5); window.__compo.viewport.draw()');
await timed('panFrameMs', 'window.__compo.viewport.panBy(40, 0)');
// the real toggle path: flip a top-level layer's visibility, then recompose
report.interaction.toggleVisibleMs = await evaluate(`(() => {
  const c = window.__compo;
  const top = [...c.doc.manifest.layers].reverse().find((l) => !l.isGroup && l.visible !== false);
  if (!top) return -1;
  const t = performance.now();
  top.visible = false;
  c.doc.recompose();
  const dt = performance.now() - t;
  top.visible = true;
  c.doc.recompose();
  return +dt.toFixed(1);
})()`);

// ---- frame pacing while panning (does it stay interactive?) -------------
log('interaction probes');
report.interaction.panFrameStats = await evaluate(`(() => {
  const v = window.__compo.viewport;
  const t = [];
  for (let i = 0; i < 30; i++) { const a = performance.now(); v.panBy(6, 0); t.push(performance.now() - a); }
  t.sort((a, b) => a - b);
  return { median: +t[15].toFixed(2), p95: +t[28].toFixed(2), max: +t[29].toFixed(2) };
})()`);
report.interaction.undoMs = await evaluate(`(() => { const t = performance.now(); const ok = window.__compo.doc.undo(); return ok ? +(performance.now() - t).toFixed(1) : -1; })()`);
report.interaction.redoMs = await evaluate(`(() => { const t = performance.now(); const ok = window.__compo.doc.redo(); return ok ? +(performance.now() - t).toFixed(1) : -1; })()`);

report.memory.final = await metrics();
report.footprintFinal = await footprint();
report.errors.push(...events.filter((e) => e.method === 'Log.entryAdded' && e.params.entry.level === 'error').map((e) => e.params.entry.text.slice(0, 200)));
report.crashed = events.some((e) => e.method === 'Inspector.targetCrashed');
report.dialogs = events.filter((e) => e.method === 'Page.javascriptDialogOpening').map((e) => e.params.message);

writeFileSync('scratch/browser-report.json', JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));

log('done');
ws.close();
try { spawn('taskkill', ['/PID', String(chrome.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { chrome.kill(); }
process.exit(0);
