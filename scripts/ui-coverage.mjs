/**
 * Feature reachability & functionality sweep — walks EVERY menubar item,
 * toolbar tool and panel adjustment through the real UI and classifies what
 * happens. Answers "还有多少个'常规入口找不到/点了没反应'的功能":
 *
 *   node scripts/ui-coverage.mjs          # full sweep → docs/feature-coverage.md body
 *
 * Requires the dev server on :1421. Each item fires against a prepared
 * document (paint + selection + text + adjustment present), so items with
 * preconditions get a fair chance. Outcomes: dialog / composite-change /
 * history-advance / status-change / NOTHING (suspect).
 */
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const HEADLESS = !process.argv.includes('--headed');
const PORT = 9700 + (process.pid % 200);
const SHOTS = resolve('scratch/ui-coverage');
const CHROME = `${process.env.LOCALAPPDATA}\\ms-playwright\\chromium-1208\\chrome-win64\\chrome.exe`;

const chrome = spawn(CHROME, [
  `--remote-debugging-port=${PORT}`, `--user-data-dir=tmp/chrome-profile-cov-${Date.now()}`,
  '--no-sandbox', '--disable-dev-shm-usage', '--no-first-run', '--no-default-browser-check',
  '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding',
  '--window-size=1280,800', '--headless=new', 'about:blank',
], { stdio: 'ignore' });

async function httpJson(path) { return (await fetch(`http://127.0.0.1:${PORT}${path}`)).json(); }
let target = null;
for (let i = 0; i < 100 && !target; i++) {
  try { target = (await httpJson('/json/list')).find((t) => t.type === 'page'); } catch { /* up */ }
  if (!target) await sleep(200);
}
if (!target) { console.error('chrome never came up'); chrome.kill(); process.exit(1); }
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
let seq = 0;
const pending = new Map();
const consoleLines = [];
ws.onmessage = (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.rej(new Error(m.error.message)) : p.res(m.result); return; }
  if (m.method === 'Runtime.consoleAPICalled' && ['warning', 'error'].includes(m.params.type)) {
    consoleLines.push(m.params.args.map((a) => a.value ?? a.description ?? '').join(' ').slice(0, 160));
    if (consoleLines.length > 30) consoleLines.shift();
  }
};
ws.onclose = () => { for (const [, p] of pending) p.rej(new Error('CDP closed')); pending.clear(); };
const send = (method, params = {}) => new Promise((res, rej) => {
  const id = ++seq;
  pending.set(id, { res, rej, method });
  ws.send(JSON.stringify({ id, method, params }));
  const t = setTimeout(() => { if (pending.has(id)) { pending.get(id).rej(new Error(`${method} 无响应`)); pending.delete(id); } }, 30000);
  t.unref?.();
});
const evaluate = async (expression) => {
  const r = await Promise.race([
    send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }),
    new Promise((_, rej) => setTimeout(() => rej(new Error('evaluate 超时: ' + expression.slice(0, 60))), 20000)),
  ]);
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
  return r.result.value;
};
const shot = async (path) => { const { data } = await send('Page.captureScreenshot', { format: 'png' }); writeFileSync(path, Buffer.from(data, 'base64')); };
await send('Page.enable'); await send('Runtime.enable');
// auto-answer native dialogs (confirm() in the external-change guard etc.)
// so nothing blocks the renderer mid-sweep
ws_onmessage_chain: {
  const prev = ws.onmessage;
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.method === 'Page.javascriptDialogOpening') { send('Page.handleJavaScriptDialog', { accept: true }).catch(() => {}); return; }
    prev?.(ev);
  };
}

const nav = async (url) => {
  await send('Page.navigate', { url });
  for (let i = 0; i < 100; i++) {
    try { if (await evaluate(`!!window.__compo && !!window.__compo.doc.manifest`)) break; } catch { /* nav */ }
    await sleep(250);
  }
  await sleep(800);
};

// prepare a state where most preconditions hold: paint + selection + text + adjustment
const PREPARE = `
(async () => {
  const C = window.__compo;
  const cv = document.getElementById('viewport');
  const r = cv.getBoundingClientRect();
  const mk = (t, x, y, b) => new PointerEvent(t, { bubbles: true, cancelable: true, pointerId: 60, pointerType: 'mouse', clientX: r.x + x, clientY: r.y + y, button: 0, buttons: b });
  // paint a stroke (so pixel ops have content)
  document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'b', code: 'KeyB', bubbles: true, cancelable: true }));
  cv.dispatchEvent(mk('pointerdown', r.width * 0.3, r.height * 0.7, 1));
  for (let i = 1; i <= 4; i++) cv.dispatchEvent(mk('pointermove', r.width * (0.3 + i * 0.05), r.height * 0.7, 1));
  cv.dispatchEvent(mk('pointerup', r.width * 0.5, r.height * 0.7, 0));
  await new Promise(res => setTimeout(res, 300));
  // a marquee selection (so selection ops have one)
  document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'm', code: 'KeyM', bubbles: true, cancelable: true }));
  cv.dispatchEvent(mk('pointerdown', r.width * 0.2, r.height * 0.2, 1));
  cv.dispatchEvent(mk('pointermove', r.width * 0.5, r.height * 0.5, 1));
  cv.dispatchEvent(mk('pointerup', r.width * 0.5, r.height * 0.5, 0));
  await new Promise(res => setTimeout(res, 300));
  return { ready: true, hist: C.doc.pastCount };
})()`;

const observe = `
(async () => {
  await new Promise(res => setTimeout(res, 700));
  const C = window.__compo;
  const wrap = [...document.querySelectorAll('.dialog-wrap')].find(w => w.getBoundingClientRect().height > 0);
  const ctx = document.querySelector('.ctx-menu');
  const out = {
    hist: C.doc.pastCount,
    dialog: wrap ? (wrap.querySelector('.dialog-head span')?.textContent ?? 'dialog') : null,
    ctxItems: ctx ? [...ctx.querySelectorAll('button')].map(b => b.textContent.trim().slice(0, 14)) : null,
    status: document.getElementById('st-tool').textContent,
    toast: document.getElementById('toast')?.classList.contains('show') ? document.getElementById('toast').textContent : null,
  };
  // leave a clean slate for the next item
  if (wrap) { const c = wrap.querySelector('[data-act="cancel"]'); (c ?? wrap.querySelector('[data-act="ok"]'))?.click(); }
  ctx?.remove();
  return out;
})()`;

mkdirSync(SHOTS, { recursive: true });
await nav('http://localhost:1421/?project=demo/sunset.compo');
await evaluate(PREPARE);

const menus = await evaluate(`[...document.querySelectorAll('#menubar .menu-title')].map(t => t.textContent)`);
const results = [];
let suspect = 0;

for (const menu of menus) {
  await evaluate(`(() => {
    const m = [...document.querySelectorAll('#menubar .menu-title')].find(x => x.textContent === ${JSON.stringify(menu)});
    m.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  })()`);
  await sleep(300);
  const list = await evaluate(`(() => {
    const drops = [...document.querySelectorAll('.menu-drop')].filter(d => d.getBoundingClientRect().height > 0);
    const drop = drops[drops.length - 1];
    if (!drop) return [];
    return [...new Set([...drop.querySelectorAll('button')].map(b => b.textContent.trim()))];
  })()`).catch((e) => { console.log('  (menu snapshot failed, skipping: ' + String(e.message).slice(0, 50) + ')'); return []; });
  await sleep(500);
  for (const label of list) {
    if (!label || label === menu) continue;
    const hist0 = await evaluate(`window.__compo.doc.pastCount`);
    const comp0 = await evaluate(`document.getElementById('viewport').toDataURL('image/png').length`);
    const clicked = await evaluate(`(() => {
      const open = [...document.querySelectorAll('.menu-title')].find(x => x.classList.contains('open'));
      if (!open) return 'menu-closed';
      const btns = [...document.querySelectorAll('button')].filter(b => b.getBoundingClientRect().height > 0);
      const item = btns.find(b => b.textContent.trim() === ${JSON.stringify(label)});
      if (!item) return 'not-found';
      item.click();
      return 'clicked';
    })()`);
    const HEAVY = ['选择主体', '保存', '另存为…', '打开', 'CMYK'];
    if (clicked !== 'clicked') {
      // reopen the menu and retry once
      await evaluate(`(() => {
        const m = [...document.querySelectorAll('#menubar .menu-title')].find(x => x.textContent === ${JSON.stringify(menu)});
        m.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      })()`);
      await sleep(300);
      await evaluate(`(() => {
        const btns = [...document.querySelectorAll('button')].filter(b => b.getBoundingClientRect().height > 0);
        const item = btns.find(b => b.textContent.trim() === ${JSON.stringify(label)});
        item?.click();
      })()`);
    }
    const obs = await evaluate(observe).catch((e) => ({ error: String(e.message).slice(0, 80) }));
    if (HEAVY.includes(label)) await sleep(8000); // ML/IO items settle async
    const comp1 = await evaluate(`document.getElementById('viewport').toDataURL('image/png').length`).catch(() => -1);
    const hist1 = await evaluate(`window.__compo.doc.pastCount`).catch(() => -1);
    const effects = [];
    if (obs.dialog) effects.push('dialog:' + obs.dialog.slice(0, 18));
    if (obs.ctxItems) effects.push('ctxmenu:' + obs.ctxItems.length);
    if (hist1 > hist0) effects.push('history+');
    if (comp1 !== comp0 && comp1 > 0 && comp0 > 0) effects.push('composite±');
    if (obs.toast) effects.push('toast');
    if (obs.status && obs.status !== '移动' && obs.status !== '像素绘制') effects.push('status:' + obs.status.slice(0, 8));
    if (obs.error) effects.push('ERROR:' + obs.error.slice(0, 40));
    const outcome = effects.length ? effects.join(',') : 'NOTHING';
    if (outcome === 'NOTHING') suspect++;
    results.push({ menu, label, outcome });
    console.log(`${outcome === 'NOTHING' ? '·' : '✓'} ${menu} ▸ ${label} → ${outcome}`);
    if (outcome.includes('ERROR')) await shot(join(SHOTS, 'err.png'));
    await sleep(150);
  }
  // close any open menu
  await evaluate(`document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true })); 'esc'`);
  await sleep(200);
}

// ---- toolbar tools + panel adjustments -------------------------------------
await nav('http://localhost:1421/?project=demo/sunset.compo');
await evaluate(PREPARE);
const tools = await evaluate(`[...document.querySelectorAll('#toolbar [data-tool]')].map(b => b.dataset.tool)`);
for (const tool of tools) {
  const before = await evaluate(`(() => ({ st: document.getElementById('st-tool').textContent }))()`).catch(() => null);
  await evaluate(`(() => { const b = document.querySelector('[data-tool="' + ${JSON.stringify(tool)} + '"]'); b && b.click(); })()`);

  await sleep(350);
  const after = await evaluate(`(() => ({ st: document.getElementById('st-tool').textContent }))()`).catch(() => null);
  const effect = after && before && after.st !== before.st ? 'tool-switched' : 'NOTHING';
  if (effect === 'NOTHING') suspect++;
  results.push({ menu: 'tools', label: tool, outcome: effect });
  console.log((effect === 'NOTHING' ? '- ' : 'ok ') + 'tools > ' + tool + ' -> ' + effect);
}
const adjustments = await evaluate(`[...document.querySelectorAll('#btn-add-adjustment option')].map(o => o.value).filter(v => v)`);
for (const adj of adjustments) {
  const hist0 = await evaluate(`window.__compo.doc.pastCount`);
  await evaluate(`(() => {
    const sel = document.getElementById('btn-add-adjustment');
    sel.value = ` + JSON.stringify(adj) + `;
    sel.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await sleep(500);
  const obs = await evaluate(observe).catch((e) => ({ error: String(e.message).slice(0, 60) }));
  const hist1 = await evaluate(`window.__compo.doc.pastCount`).catch(() => -1);
  const ok = obs.dialog && hist1 > hist0;
  if (!ok) suspect++;
  results.push({ menu: 'adjust', label: adj, outcome: ok ? 'dialog:' + String(obs.dialog).slice(0, 22) : 'NOTHING' });
  console.log((ok ? 'ok ' : '- ') + 'adjust > ' + adj + ' -> ' + (ok ? 'dialog' : 'NOTHING'));
}

console.log(`\n${results.length} items swept, ${results.filter(r => r.outcome === 'NOTHING').length} NOTHING, ${results.filter(r => r.outcome.includes('ERROR')).length} errors`);
writeFileSync(join(SHOTS, 'coverage.json'), JSON.stringify({ results, consoleTail: consoleLines.slice(-8) }, null, 2));
try { spawn('taskkill', ['/PID', String(chrome.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { chrome.kill(); }
process.exit(0);
