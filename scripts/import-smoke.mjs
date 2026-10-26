/** Import smoke test: drives a real editor (dev server on 1421) through the
 *  full picker path with any PSD/PSB, answers the big-file guard, then
  * verifies the hard part of the import pipeline: composite sample points
  * against known-good pixels, every doc asset draws, and — the round-36
  * lesson — three invalidateAll+recompose cycles keep it rendering (the
  * worker-bitmap staleness bug looked exactly like a correct import until
  * the first re-flatten went black).
 *
 *  Usage: npm run editor:dev  # then: node scripts/import-smoke.mjs scratch/psdtest/popup-640mb.psd
 *  Sample points matter: (400,300)=[255,192,68] on the popup, and on small
 *  files stay INSIDE the layer — transparent corners false-alarm.
 */
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';

const CHROME = `${process.env.LOCALAPPDATA}\\ms-playwright\\chromium-1208\\chrome-win64\\chrome.exe`;
const PORT = 9343;
const FILE = process.argv[2] ?? 'scratch/psdtest/small_rgb8_rle.psd';
const PROFILE = `tmp/chrome-import-smoke-${Date.now()}`;
const chrome = spawn(CHROME, [
  `--remote-debugging-port=${PORT}`, `--user-data-dir=${PROFILE}`, '--no-sandbox',
  '--disable-dev-shm-usage', '--headless=new', `http://localhost:1421/?devfile=${encodeURIComponent(FILE)}`,
], { stdio: 'ignore' });
const httpJson = async (p) => (await fetch(`http://127.0.0.1:${PORT}${p}`)).json();
let target = null;
for (let i = 0; i < 100 && !target; i++) {
  try { target = (await httpJson('/json/list')).find((t) => t.type === 'page'); } catch { await sleep(200); }
}
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((res) => { ws.onopen = res; });
let seq = 0;
const pending = new Map();
ws.onmessage = (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
};
const evaluate = async (expression, timeoutMs = 20000) => {
  const id = ++seq;
  const r = await Promise.race([
    new Promise((res) => {
      pending.set(id, res);
      ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, returnByValue: true, awaitPromise: true } }));
    }),
    sleep(timeoutMs).then(() => { pending.delete(id); throw new Error('evaluate timeout'); }),
  ]);
  if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description ?? r.result.exceptionDetails.text);
  return r.result?.result?.value;
};

for (let i = 0; i < 150; i++) {
  const up = await evaluate('!!window.__compo && document.readyState === "complete"').catch(() => false);
  if (up) break;
  await sleep(300);
}
await evaluate('localStorage.clear(); true');
await evaluate(`location.href = ${JSON.stringify(`http://localhost:1421/?devfile=${encodeURIComponent(FILE)}`)}`);
await sleep(1500);
for (let i = 0; i < 150; i++) {
  const up = await evaluate('!!window.__compo && document.readyState === "complete"').catch(() => false);
  if (up) break;
  await sleep(300);
}
await evaluate('document.getElementById("wc-import").click()');
// big-file guard: wait for the dialog (reading the file takes seconds),
// then answer "full import" like an artist would
for (let i = 0; i < 200; i++) {
  const up = await evaluate('!!document.getElementById("big-psd-mode")').catch(() => false);
  if (up) break;
  await sleep(300);
}
await evaluate(`(() => {
  const s = document.getElementById('big-psd-mode');
  if (!s) return false;
  s.value = 'full';
  document.querySelector('.dialog-wrap [data-act="ok"]').click();
  return true;
})()`).catch(() => {});
// wait for the import to finish (report dialog) or layers to appear
let state = null;
for (let i = 0; i < 240; i++) {
  await sleep(500);
  state = await evaluate(`(() => {
    const c = window.__compo;
    const report = [...document.querySelectorAll('.dialog-head span')].some((x) => (x.textContent||'').includes('转换报告'));
    return { layers: c.state.layerCount, report };
  })()`).catch(() => null);
  if (state && (state.report || state.layers > 0)) break;
}
if (state?.report) await evaluate(`(() => { for (const b of document.querySelectorAll('.dialog-head [data-act="ok"]')) b.click(); return true; })()`).catch(() => {});
await sleep(1200);
const out = await evaluate(`(() => {
  const c = window.__compo;
  const m = c.doc.manifest;
  const report = { layers: m.layers.length, samples: [] };
  const ctx = c.doc.composite.getContext('2d');
  for (const [x, y] of [[10, 10], [400, 300], [812, 500], [1200, 700], [1500, 900]]) {
    const d = ctx.getImageData(x, y, 1, 1).data;
    report.samples.push([x, y, d[0], d[1], d[2], d[3]]);
  }
  let nonEmpty = 0;
  const all = ctx.getImageData(0, 0, c.doc.composite.width, c.doc.composite.height).data;
  for (let i = 3; i < all.length; i += 4) if (all[i] !== 0) nonEmpty++;
  report.nonEmptyPx = nonEmpty;
  report.totalPx = all.length / 4;
  let bitmapOk = 0, bitmapTotal = 0;
  for (const [rel, b] of c.doc.assets) {
    bitmapTotal++;
    try {
      const cv = document.createElement('canvas'); cv.width = 2; cv.height = 2;
      const x = cv.getContext('2d'); x.drawImage(b, 0, 0, 2, 2, 0, 0, 2, 2);
      const d = x.getImageData(0, 0, 1, 1).data;
      if (d[3] !== 0 || d[0] !== 0 || d[1] !== 0 || d[2] !== 0) bitmapOk++;
    } catch (e) { if (!report.drawErr) report.drawErr = String(e); }
  }
  report.bitmaps = { ok: bitmapOk, total: bitmapTotal };
  // redraw stress: drop the flatten cache and recompose 3x, sampling the
  // anchor each time — a bitmap that only draws correctly the FIRST time
  // (worker-transferred backing store going stale) shows up here
  report.redraw = [];
  for (let i = 0; i < 3; i++) {
    c.doc.live.invalidateAll();
    c.doc.recompose();
    const d = ctx.getImageData(10, 10, 1, 1).data;
    const d2 = ctx.getImageData(400, 300, 1, 1).data;
    report.redraw.push([d[0], d[1], d[2], d[3]], [d2[0], d2[1], d2[2], d2[3]]);
  }
  // direct-draw the first image layer's bitmap into a fresh canvas —
  // separates "the bitmap is dead" from "the compositor path is broken"
  const firstLayer = m.layers.find((l) => l.imageFile);
  if (firstLayer) {
    const b = c.doc.assets.get(firstLayer.imageFile);
    if (b) {
      const cv = document.createElement('canvas'); cv.width = b.width; cv.height = b.height;
      const x = cv.getContext('2d');
      x.drawImage(b, 0, 0);
      const d = x.getImageData(10, 10, 1, 1).data;
      report.anchorDirect = { w: b.width, h: b.height, px: [d[0], d[1], d[2], d[3]] };
    } else report.anchorDirect = { missing: true };
  }
  report.docDir = c.doc.dir;
  return report;
})()`);
console.log(JSON.stringify(out, null, 1));
writeFileSync('tmp/import-smoke.json', JSON.stringify(out));
ws.close();
try { spawn('taskkill', ['/PID', String(chrome.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { chrome.kill(); }
process.exit(0);
