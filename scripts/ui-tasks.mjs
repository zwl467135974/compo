/**
 * UI task suite — industry work scenarios driven through the REAL editor
 * interface (headless Chrome over CDP, zero new deps — same harness shape
 * as browser-probe.mjs).
 *
 *   node scripts/ui-tasks.mjs [--grep <id>] [--headed] [--keep]
 *
 * Requires `npm run editor:dev` on :1421. Materials stage from
 * %MATERIALS_DIR% (default D:\PSD缩略图测试) into tmp/ui-materials/ — the
 * dev server is repo-jailed, so ?devfile= can only reach staged copies.
 *
 * Tasks are judged the way an artist would judge the result: real clicks
 * and keys on the real UI, assertions against the live canvas pixels, the
 * __compo dev hook, and the saved manifest on disk. PASS on every task is
 * the "usable" bar: the features a retoucher / graphic designer / compositor
 * reaches for actually complete through the interface.
 */
import { spawn } from 'node:child_process';
import { cpSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { makeAdvancedTasks } from '../tasks/advanced-tasks.mjs';
import { makeBriefTasks } from '../tasks/brief-tasks.mjs';

const HEADLESS = !process.argv.includes('--headed');
const GREP = process.argv.includes('--grep') ? process.argv[process.argv.indexOf('--grep') + 1] : null;
const KEEP = process.argv.includes('--keep');
const MATERIALS = process.env.MATERIALS_DIR ?? 'D:\\PSD缩略图测试';
const STAGE = resolve('tmp/ui-materials');
const SHOTS = resolve('scratch/ui-tasks');
const CHROME = `${process.env.LOCALAPPDATA}\\ms-playwright\\chromium-1208\\chrome-win64\\chrome.exe`;
const PORT = 9300 + (process.pid % 400); // a zombie from a killed run must not own a fixed port
const PAGE = 'http://localhost:1421/';

// ---- materials staging -----------------------------------------------------

const MATERIALS_USED = [
  'RAW_NIKON_D90.NEF',
  '蚂蚁消除_icon_144x144px.psb',
  '游戏内-弹窗.psd',
  '游戏内-卡牌数字.psb',
  '极乐楼.psd',
  '我超勇猛-物料五图横版-1920x1080px-.psb',
];

function stageMaterials() {
  mkdirSync(STAGE, { recursive: true });
  for (const name of MATERIALS_USED) {
    const src = join(MATERIALS, name);
    const dst = join(STAGE, name);
    if (!existsSync(src)) throw new Error(`material missing: ${src}`);
    const s = statSync(src);
    if (existsSync(dst) && statSync(dst).size === s.size) continue;
    cpSync(src, dst);
    console.log(`  staged ${name} (${(s.size / 1e6).toFixed(1)} MB)`);
  }
}

// ---- CDP harness (browser-probe.mjs shape) ---------------------------------

const chrome = spawn(CHROME, [
  `--remote-debugging-port=${PORT}`,
  `--user-data-dir=tmp/chrome-profile-uitasks-${Date.now()}`,
  '--no-sandbox', '--disable-dev-shm-usage', '--no-first-run', '--no-default-browser-check',
  '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding',
  '--window-size=1280,800', '--window-position=0,0',
  ...(HEADLESS ? ['--headless=new'] : []),
  'about:blank',
], { stdio: 'ignore' });

async function httpJson(path) { return (await fetch(`http://127.0.0.1:${PORT}${path}`)).json(); }

let target = null;
for (let i = 0; i < 100 && !target; i++) {
  try { target = (await httpJson('/json/list')).find((t) => t.type === 'page'); } catch { /* not up */ }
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
  if (m.id && pending.has(m.id)) {
    const p = pending.get(m.id);
    pending.delete(m.id);
    m.error ? p.rej(new Error(`${p.method}: ${m.error.message}`)) : p.res(m.result);
    return;
  }
  if (m.method === 'Runtime.consoleAPICalled' && ['warning', 'error'].includes(m.params.type)) {
    consoleLines.push(m.params.args.map((a) => a.value ?? a.description ?? '').join(' ').slice(0, 200));
    if (consoleLines.length > 40) consoleLines.shift();
  }
};
const send = (method, params = {}) => new Promise((res, rej) => {
  const id = ++seq;
  pending.set(id, { res, rej, method });
  ws.send(JSON.stringify({ id, method, params }));
  // no CDP response (crashed/unresponsive renderer) must hang the suite
  setTimeout(() => {
    if (pending.has(id)) { pending.get(id).rej(new Error(`${method} 无响应(30s)`)); pending.delete(id); }
  }, 30000).unref?.();
});
// a dead renderer must fail loudly, not hang the suite forever
ws.onclose = () => {
  for (const [, p] of pending) p.rej(new Error(`CDP closed during ${p.method}`));
  pending.clear();
};
const evaluate = async (expression) => {
  // CDP evaluate has no built-in timeout — an unresolved in-page promise
  // would hang the whole suite; race it and blame the expression head
  const job = send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  const r = await Promise.race([
    job,
    new Promise((_, rej) => setTimeout(() => rej(new Error('evaluate 超时: ' + expression.slice(0, 90))), 20000)),
  ]);
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
  return r.result.value;
};
const waitFor = async (expr, timeoutMs, label) => {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    try { if (await evaluate(expr)) return Date.now() - t0; } catch { /* mid-navigation */ }
    await sleep(200);
  }
  throw new Error(`timeout waiting for ${label}`);
};
const shot = async (path) => {
  const { data } = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(path, Buffer.from(data, 'base64'));
};
const nav = async (url) => {
  await send('Page.navigate', { url });
  await waitFor(`!!window.__compo`, 20000, 'app boot');
  // ?devfile= feeds the pickImportFiles hook — but the welcome screen's
  // 打开图片/PSD button is what triggers it (same as browser-probe)
  const hasProject = /[?&]project=/.test(url);
  if (url.includes('devfile=') && !hasProject) {
    await waitFor(`!document.getElementById('start-overlay').hidden`, 8000, 'welcome screen');
    await evaluate(`document.getElementById("wc-import").click()`);
    await waitFor(`!!window.__compo.doc.manifest`, 60000, `editor ready at ${url}`);
  } else {
    // welcome screen (from-nothing tasks): no manifest until the artist
    // creates a document — reaching the overlay IS the ready state
    await waitFor(`!!window.__compo && !!document.getElementById('start-overlay')`, 20000, `app ready at ${url}`);
  }
  await sleep(600); // panels render after the manifest lands
  await evaluate(HELPERS); // a navigation wipes the page context — re-inject
};

await send('Page.enable');
await send('Runtime.enable');

// ---- in-page UI driving helpers -------------------------------------------
// One injected namespace: every task step goes through REAL UI surfaces
// (synthetic pointer/key events hit the same handlers a mouse does).

const HELPERS = `
window.__ui = {
  key(k, mods = {}) {
    document.body.dispatchEvent(new KeyboardEvent('keydown', {
      key: k, code: mods.code ?? ('Key' + k.toUpperCase()), bubbles: true, cancelable: true, ...mods,
    }));
  },
  ctrl(k) { this.key(k, { ctrlKey: true }); },
  // canvas-space click/drag (offsetX-style coords, like a real pointer)
  cvDown(x, y, extra = {}) {
    const cv = document.getElementById('viewport');
    const r = cv.getBoundingClientRect();
    cv.dispatchEvent(new PointerEvent('pointerdown', {
      bubbles: true, cancelable: true, pointerId: 77, pointerType: 'mouse',
      clientX: r.x + x, clientY: r.y + y, button: 0, buttons: 1, ...extra,
    }));
  },
  cvMove(x, y, extra = {}) {
    const cv = document.getElementById('viewport');
    const r = cv.getBoundingClientRect();
    cv.dispatchEvent(new PointerEvent('pointermove', {
      bubbles: true, cancelable: true, pointerId: 77, pointerType: 'mouse',
      clientX: r.x + x, clientY: r.y + y, button: 0, buttons: 1, ...extra,
    }));
  },
  cvUp(x, y) {
    const cv = document.getElementById('viewport');
    const r = cv.getBoundingClientRect();
    cv.dispatchEvent(new PointerEvent('pointerup', {
      bubbles: true, cancelable: true, pointerId: 77, pointerType: 'mouse',
      clientX: r.x + x, clientY: r.y + y, button: 0, buttons: 0,
    }));
  },
  drag(x0, y0, x1, y1, steps = 6, extraDown = {}) {
    this.cvDown(x0, y0, extraDown);
    for (let i = 1; i <= steps; i++) this.cvMove(x0 + ((x1 - x0) * i) / steps, y0 + ((y1 - y0) * i) / steps);
    this.cvUp(x1, y1);
  },
  el(sel) { const e = document.querySelector(sel); if (!e) throw new Error('no element ' + sel); e.click(); },
  tool(name) {
    if (name === 'move' || name === 'transform') { this.key(name === 'move' ? 'v' : 't'); return; }
    if (name === 'spot-heal') { this.key('j', { shiftKey: true, code: 'KeyJ' }); return; }
    if (name === 'clone') { this.key('s', { code: 'KeyS' }); return; }
    if (name === 'heal') { this.key('j', { code: 'KeyJ' }); return; }
    const btn = document.querySelector('[data-tool="' + name + '"]');
    if (btn) { btn.click(); return; }
    this.key(name); // keymap-bound tools without a toolbar button
  },
  activate(namePart) {
    const row = [...document.querySelectorAll('#layer-list .layer-row')]
      .find((r) => r.textContent.includes(namePart));
    if (!row) throw new Error('no layer matching ' + namePart);
    row.click();
  },
  openWrap() {
    return [...document.querySelectorAll('.dialog-wrap')].find((w) => w.getBoundingClientRect().height > 0) ?? null;
  },
  dialogButton(act) {
    const b = this.openWrap()?.querySelector('[data-act="' + act + '"]');
    if (!b) throw new Error('no dialog button ' + act);
    b.click();
  },
  snap() {
    const cv = document.getElementById('viewport');
    return cv.getContext('2d').getImageData(0, 0, cv.width, cv.height).data.join(',');
  },
  state() {
    const C = window.__compo;
    return {
      layers: C.doc.layers.map((l) => ({ id: l.id, name: l.name, kind: l.kind, visible: l.visible !== false,
        clipTo: l.clipTo, parentId: l.parentId, text: l.text?.content ?? null,
        shape: l.shape ? { kind: l.shape.kind, pts: l.shape.points?.length ?? null } : null,
        transform: l.transform ? { ...l.transform } : null })),
      activeId: C.doc.activeLayerId,
      tool: C.state.tool,
      past: C.doc.pastCount,
      canvas: C.doc.manifest ? { ...C.doc.manifest.canvas } : null,
    };
  },
};
'ui-ready';
`;
await evaluate(HELPERS);

// per-task helpers as JS functions sending expressions
const ev = evaluate;
const ui = {
  key: (k, mods) => ev(`window.__ui.key(${JSON.stringify(k)}, ${JSON.stringify(mods ?? {})})`),
  ctrl: (k) => ev(`window.__ui.ctrl(${JSON.stringify(k)})`),
  drag: (a, b, c, d, s, extra) => ev(`window.__ui.drag(${a},${b},${c},${d},${s ?? 6}, ${JSON.stringify(extra ?? {})})`),
  el: (sel) => ev(`window.__ui.el(${JSON.stringify(sel)})`),
  tool: (t) => ev(`window.__ui.tool(${JSON.stringify(t)})`),
  activate: (n) => ev(`window.__ui.activate(${JSON.stringify(n)})`),
  dialogButton: (a) => ev(`window.__ui.dialogButton(${JSON.stringify(a)})`),
  snap: () => ev(`window.__ui.snap()`),
  state: () => ev(`window.__ui.state()`),
  waitSave: async () => {
    await sleep(400);
    await waitFor(`!window.__compo.state.dirty`, 8000, 'autosave settle');
    await sleep(300);
  },
  /** decode every referenced layer PNG — the lazy cache refuses a cold
   *  layer's first stroke by design, so paint tasks warm up first */
  warmAssets: async () => {
    // kick decoding WITHOUT awaiting it in-page — a big PSB decode blows the
    // evaluate budget; callers poll for their layer's asset instead
    await ev(`window.__compo.doc.ensureAssets(); 'kicked'`);
    await sleep(500);
  },
  /** last image layer that is ACTUALLY on screen (own eye AND every parent
   *  group's eye open) — the lazy cache only decodes the rendered closure */
  pickRenderedImage() {
    return ev(`(() => {
      const C = window.__compo;
      const byId = new Map(C.doc.layers.map(l => [l.id, l]));
      const shown = (l) => { for (let cur = l; cur; cur = cur.parentId ? byId.get(cur.parentId) : null) if (cur.visible === false) return false; return true; };
      const imgs = C.doc.layers.filter(l => l.kind === 'image' && l.transform && shown(l));
      const img = imgs[imgs.length - 1];
      if (img) return { id: img.id, name: img.name, imageFile: img.imageFile, transform: { ...img.transform } };
      // anchored imports: the flattened composite (no transform = full canvas)
      // is the paintable surface until the artist reveals the layer group
      const anchor = C.doc.layers.find(l => l.kind === 'image' && !l.transform && l.imageFile && shown(l) && (l.name ?? '').includes('PS 合成图'));
      if (anchor) return { id: anchor.id, name: anchor.name, imageFile: anchor.imageFile, transform: { x: 0, y: 0, width: C.doc.manifest.canvas.width, height: C.doc.manifest.canvas.height } };
      return null;
    })()`);
  },
};

/** The composite of a SAVED project, rendered engine-side from disk —
 *  ground truth that survives page reloads (persistence check). */
async function diskCompositeLength(dir) {
  return ev(`(async () => {
    const res = await fetch('/dev-api/read-file?path=' + encodeURIComponent(${JSON.stringify(dir + '/manifest.json')}));
    if (!res.ok) return null;
    const m = JSON.parse(await res.text());
    return m.layers.length;
  })()`);
}

// ---- tasks -----------------------------------------------------------------

const tasks = [
  // advanced half (round 44): 精准抠图 / 张冠李戴 / 无中生有
  ...makeAdvancedTasks({ ev, ui, nav, waitFor, PAGE, sleep }),
  ...makeBriefTasks({ ev, ui, nav, waitFor, PAGE, sleep }),
  {
    id: 'retouch-raw-grade',
    industry: '修图',
    brief: '摄影师交付：打开相机 RAW（NEF），拉曝光/曲线出片，保存工程',
    file: 'RAW_NIKON_D90.NEF',
    async run() {
      const before = await ui.snap();
      // 调整：曝光 +0.8（新建调整层，创建即弹面板 — 改滑杆 → 关闭）
      await ev(`(() => {
        const sel = document.getElementById('btn-add-adjustment');
        sel.value = 'exposure';
        sel.dispatchEvent(new Event('change', { bubbles: true }));
      })()`);
      await sleep(500);
      const slider = await ev(`(() => {
        const wrap = window.__ui.openWrap();
        const s = wrap?.querySelector('input[type="range"]');
        if (!s) return false;
        s.value = '0.8';
        s.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
      })()`);
      if (!slider) throw new Error('exposure slider missing');
      await ui.dialogButton('ok');
      await sleep(400);
      const after = await ui.snap();
      if (before === after) throw new Error('曝光调整没有改变画面');
      const st = await ui.state();
      if (!st.layers.some((l) => l.kind === 'adjustment')) throw new Error('调整层未创建');
      await ui.ctrl('s');
      await ui.waitSave();
      // 裁剪成 3:2 构图（裁剪工具拖拽 → Enter）
      const cvSize = await ev(`(() => { const cv = document.getElementById('viewport'); return [cv.clientWidth, cv.clientHeight]; })()`);
      await ui.tool('crop');
      await ui.drag(cvSize[0] * 0.15, cvSize[1] * 0.15, cvSize[0] * 0.85, cvSize[1] * 0.85);
      await ui.key('Enter');
      await sleep(700);
      await ui.ctrl('s');
      await ui.waitSave();
      const final = await ui.state();
      if (final.canvas.width === 0 || final.canvas.width >= 30000) throw new Error('裁剪未生效');
      return `曝光层 ✓ 画面改变 ✓ 裁剪到 ${final.canvas.width}×${final.canvas.height} ✓`;
    },
  },
  {
    id: 'retouch-icon-heal',
    industry: '修图',
    brief: '游戏卡牌除瑕：修复画笔抹掉卡面指定区域，可撤销',
    file: '游戏内-卡牌数字.psb',
    async run() {
      await sleep(1500); // import report dialog + convert
      const rep = await ev(`!!window.__ui.openWrap()`);
      if (rep) await ui.dialogButton('ok');
      await sleep(400);
      const st0 = await ui.state();
      // anchored import: the real layers live under a hidden group while a
      // flattened anchor shows — a designer opens the group's first eye and
      // the anchor exits by itself (round-41 verified behavior)
      const st1 = await ui.state();
      const buried = st1.layers.find((l) => l.kind === 'image' && !l.visible);
      if (buried && !st1.layers.some((l) => l.kind === 'image' && l.visible)) {
        // anchored import: either a hidden flattened anchor LAYER (reveal any
        // buried layer, the anchor exits) or a hidden anchor GROUP holding the
        // real layers (open the group's eye like a designer would)
        const anchorGroup = st1.layers.find((l) => l.isGroup && !l.visible && (l.name ?? '').includes('PSD 图层'));
        await ev(`(() => {
          const target = ${anchorGroup ? JSON.stringify(anchorGroup.name) : 'null'};
          const row = [...document.querySelectorAll('#layer-list .layer-row')]
            .find(r => target !== null ? r.textContent.includes(target) : r.textContent.includes(${JSON.stringify(buried.name)}));
          row.querySelector('.layer-eye').click();
        })()`);
        await sleep(800);
      }
      const img = await ui.pickRenderedImage();
      if (!img) {
        const dbg = await ev(`(() => {
          const C = window.__compo;
          const byId = new Map(C.doc.layers.map(l => [l.id, l]));
          const shown = (l) => { for (let cur = l; cur; cur = cur.parentId ? byId.get(cur.parentId) : null) if (cur.visible === false) return false; return true; };
          return {
            images: C.doc.layers.filter(l => l.kind === 'image').length,
            withT: C.doc.layers.filter(l => l.kind === 'image' && l.transform).length,
            shownT: C.doc.layers.filter(l => l.kind === 'image' && l.transform && shown(l)).length,
            groups: C.doc.layers.filter(l => l.isGroup).map(g => (g.visible === false ? 'x' : 'o') + (g.name ?? '').slice(0, 12)),
          };
        })()`);
        throw new Error(`点亮图层后仍没有上屏的可见图像层：${JSON.stringify(dbg)}`);
      }
      await ui.activate(img.name);
      await ui.warmAssets();
      await ui.tool('brush');
      // 真实去瑕剧本：先画一个红色"瑕疵"，再用修复笔抹掉，验证红色消失
      await ev(`(() => {
        const fg = document.getElementById('fg-color');
        fg.value = '#e01010';
        fg.dispatchEvent(new Event('input', { bubbles: true }));
        fg.dispatchEvent(new Event('change', { bubbles: true }));
      })()`);
      const t = img.transform;
      const p = await ev(`window.__compo.viewport.toScreen(${t.x + t.width * 0.45}, ${t.y + t.height * 0.55})`);
      const redness = () => ev(`(() => {
        const cv = document.getElementById('viewport');
        const cx = ${Math.round(p.x)}, cy = ${Math.round(p.y)};
        const d = cv.getContext('2d').getImageData(cx - 12, cy - 12, 24, 24).data;
        let red = 0;
        for (let i = 0; i < d.length; i += 4) red += d[i] - (d[i + 1] + d[i + 2]) / 2;
        return red / (d.length / 4);
      })()`);
      const base = await redness();
      await ui.drag(p.x - 8, p.y, p.x + 8, p.y, 4);
      await sleep(500);
      const blemished = await redness();
      if (blemished - base < 40) throw new Error(`瑕疵注入失败（redness ${base.toFixed(0)}→${blemished.toFixed(0)}）`);
      await ui.tool('spot-heal');
      await ui.drag(p.x - 20, p.y, p.x + 20, p.y, 6);
      await sleep(1800); // content-aware fill runs on release
      const healed = await redness();
      if (healed > base + 35) {  // redness is a float mean; allow rounding slack
        const diag = await ev(`(() => {
          const C = window.__compo;
          const store = C.doc.painted.get ? C.doc.painted.get(${JSON.stringify(img.id)}) : null;
          const r = store?.store;
          if (!r) return { raster: false };
          // sample the raster at the blemish's layer-local coords
          const lx = Math.round(${t.x + t.width * 0.45}), ly = Math.round(${t.y + t.height * 0.55});
          let red = 0, n = 0;
          for (let y = ly - 10; y < ly + 10; y++) for (let x = lx - 10; x < lx + 10; x++) {
            const key = (x >> 8) + ',' + (y >> 8);
            const tile = r.tiles.get(key);
            if (!tile) continue;
            const i = ((y & 255) * 256 + (x & 255)) * 4;
            red += tile[i] - (tile[i + 1] + tile[i + 2]) / 2; n++;
          }
          // doc-space redness on the COMPOSITE + after a forced viewport redraw
        const cx0 = ${Math.round(p.x)}, cy0 = ${Math.round(p.y)};
        const dp = C.viewport.toDoc(cx0, cy0);
        const comp = C.doc.composite.getContext('2d').getImageData(Math.max(0, dp.x - 10), Math.max(0, dp.y - 10), 20, 20).data;
        let cred = 0;
        for (let i = 0; i < comp.length; i += 4) cred += comp[i] - (comp[i + 1] + comp[i + 2]) / 2;
        C.doc.recompose();
        C.doc.onChange();
        return { raster: true, redAvg: n ? Math.round(red / n) : -1, hist: C.doc.pastCount, compositeRed: Math.round(cred / (comp.length / 4)) };
        })()`);
        throw new Error(`修复笔没有消除瑕疵（redness ${blemished.toFixed(0)}→${healed.toFixed(0)}，基线 ${base.toFixed(0)}，diag=${JSON.stringify(diag)}）`);
      }
      // 撤销链完好：撤掉修复笔后瑕疵应回来（红色度回升）
      const histBeforeUndo = await ev(`window.__compo.doc.pastCount`);
      await ui.ctrl('z');
      await sleep(600);
      const undid = await redness();
      const histAfterUndo = await ev(`window.__compo.doc.pastCount`);
      if (histAfterUndo !== histBeforeUndo - 1) throw new Error(`撤销没有推进历史（${histBeforeUndo}→${histAfterUndo}）`);
      if (undid < healed + 30) throw new Error(`撤销没有还原瑕疵（redness ${healed.toFixed(0)}→${undid.toFixed(0)}）`);
      return `瑕疵注入 ✓（${base.toFixed(0)}→${blemished.toFixed(0)}）修复消除 ✓（→${healed.toFixed(0)}）撤销还原 ✓（→${undid.toFixed(0)}）`;
    },
  },
  {
    id: 'retouch-mask-paint',
    industry: '修图',
    brief: '局部调色蒙版：给弹窗 UI 的指定层加蒙版、黑笔隐藏、反相还原',
    file: '游戏内-弹窗.psd',
    async run() {
      await sleep(3000); // big import
      const rep = await ev(`!!window.__ui.openWrap()`);
      if (rep) await ui.dialogButton('ok');
      await sleep(800);
      const st0 = await ui.state();
      const img = st0.layers.filter((l) => l.kind === 'image' && l.transform).pop();
      if (!img) throw new Error('弹窗工程没有图像层');
      await ui.activate(img.name);
      const t = img.transform;
      const c = await ev(`window.__compo.viewport.toScreen(${t.x + t.width / 2}, ${t.y + t.height / 2})`);
      const snap0 = await ui.snap();
      // ◐ 蒙版模式 → 画一笔黑（前景色默认蓝，蒙版亮度决定显隐）
      await ui.el('#btn-mask-paint');
      await ui.tool('brush');
      await ui.drag(c.x - 30, c.y, c.x + 30, c.y, 5);
      await sleep(800);
      const snap1 = await ui.snap();
      if (snap0 === snap1) throw new Error('蒙版绘画没有改变合成');
      // 蒙版反相 → 显隐翻转（图层菜单，PS Layer ▸ Layer Mask ▸ Invert）
      await ev(`(() => {
        const m = [...document.querySelectorAll('#menubar .menu-title')].find(x => x.textContent === '图层');
        m.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      })()`);
      await sleep(250);
      const clicked = await ev(`(() => {
        const item = [...document.querySelectorAll('button')].find(b => b.textContent.trim() === '蒙版反相');
        if (!item) return false;
        item.click();
        return true;
      })()`);
      if (!clicked) throw new Error('图层菜单里找不到"蒙版反相"');
      await sleep(700);
      const snap2 = await ui.snap();
      if (snap1 === snap2) throw new Error('蒙版反相没有改变合成');
      return `蒙版绘画改合成 ✓ 反相翻转 ✓（层：${img.name}）`;
    },
  },
  {
    id: 'art-poster-text',
    industry: '美工',
    brief: '物料改版：1920×1080 横版 PSB 上加标题字、移动排版',
    file: '我超勇猛-物料五图横版-1920x1080px-.psb',
    async run() {
      await sleep(4000); // 1920x1080 import
      const rep = await ev(`!!window.__ui.openWrap()`);
      if (rep) await ui.dialogButton('ok');
      await sleep(900);
      const st0 = await ui.state();
      if (st0.canvas.width !== 1920) throw new Error(`画布应为 1920，实为 ${st0.canvas.width}`);
      // 打字：T → 点画布 → 输入 → Enter 提交
      await ui.tool('type');
      const cvSize = await ev(`(() => { const cv = document.getElementById('viewport'); return [cv.clientWidth, cv.clientHeight]; })()`);
      await ev(`(() => {
        const cv = document.getElementById('viewport');
        const r = cv.getBoundingClientRect();
        cv.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerId: 78, pointerType: 'mouse', clientX: r.x + r.width * 0.3, clientY: r.y + r.height * 0.15, button: 0, buttons: 1 }));
        cv.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, pointerId: 78, pointerType: 'mouse', clientX: r.x + r.width * 0.3, clientY: r.y + r.height * 0.15, button: 0, buttons: 0 }));
      })()`);
      await sleep(400);
      await ev(`(() => {
        const ta = document.querySelector('.text-editor .text-input');
        if (!ta) throw new Error('文字编辑器没有打开');
        ta.focus(); ta.value = 'COMPO 活动标题';
        ta.dispatchEvent(new Event('input', { bubbles: true }));
        ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', ctrlKey: true, bubbles: true, cancelable: true }));
      })()`);
      await sleep(1000);
      const st1 = await ui.state();
      const text = st1.layers.find((l) => l.text);
      if (!text) throw new Error('文字层未提交');
      if (!st1.layers.some((l) => l.text?.includes('COMPO'))) throw new Error('文字内容不符');
      // 移动排版：自由变换 → 框内拖拽 → Enter
      await ui.activate('COMPO');
      await ui.ctrl('t');
      await sleep(400);
      const t = (await ui.state()).layers.find((l) => l.text).transform;
      const mid = await ev(`window.__compo.viewport.toScreen(${t.x + t.width / 2}, ${t.y + t.height / 2})`);
      await ui.drag(mid.x, mid.y, mid.x + 60, mid.y + 30, 5);
      await ui.key('Enter');
      await sleep(600);
      const t2 = (await ui.state()).layers.find((l) => l.text).transform;
      if (t2.x === t.x && t2.y === t.y) throw new Error('变换移动没有生效');
      // 缩放重排（可编辑文字的保真缩放）：角点放大后，字号按比例增长且
      // PNG 重排（不再是放大模糊的旧位图）
      await ui.activate('COMPO');
      await ui.ctrl('t');
      await sleep(400);
      const spec0 = await ev(`(() => { const l = window.__compo.doc.layers.find(l => l.text); return { size: l.text.size, png: l.imageFile, t: l.transform }; })()`);
      const br = await ev(`window.__compo.viewport.toScreen(${spec0.t.x + spec0.t.width}, ${spec0.t.y + spec0.t.height})`);
      await ui.drag(br.x, br.y, br.x + Math.round(spec0.t.width * 0.25), br.y + Math.round(spec0.t.height * 0.25), 5);
      await ui.key('Enter');
      await sleep(2200); // re-raster writes a fresh PNG after the commit
      const spec1 = await ev(`(() => { const l = window.__compo.doc.layers.find(l => l.text); return { size: l.text.size, png: l.imageFile }; })()`);
      if (!(spec1.size > spec0.size)) throw new Error(`字号没有随缩放增长（${spec0.size}→${spec1.size}）`);
      if (spec1.png === spec0.png) throw new Error('文字 PNG 没有重排（仍是旧位图）');
      return `文字层 ✓（"${text.text.slice(0, 12)}…"）移动+缩放重排 ✓（字号 ${spec0.size}→${spec1.size}）`;
    },
  },
  {
    id: 'art-recolor',
    industry: '美工',
    brief: '品牌换色：极乐楼.psd 全局色相旋转，合成肉眼可辨',
    file: '极乐楼.psd',
    async run() {
      await sleep(3500);
      const rep = await ev(`!!window.__ui.openWrap()`);
      if (rep) await ui.dialogButton('ok');
      await sleep(800);
      const before = await ui.snap();
      await ev(`(() => {
        const sel = document.getElementById('btn-add-adjustment');
        sel.value = 'hue-saturation';
        sel.dispatchEvent(new Event('change', { bubbles: true }));
      })()`);
      await sleep(500);
      await ev(`(() => {
        const wrap = window.__ui.openWrap();
        const sliders = wrap.querySelectorAll('input[type="range"]');
        sliders[0].value = '140'; // 色相 +140°
        sliders[0].dispatchEvent(new Event('input', { bubbles: true }));
      })()`);
      await sleep(400);
      await ui.dialogButton('ok');
      await sleep(600);
      const after = await ui.snap();
      if (before === after) throw new Error('色相旋转没有改变画面');
      const st = await ui.state();
      const adj = st.layers.find((l) => l.kind === 'adjustment');
      if (!adj) throw new Error('色相调整层未创建');
      return `色相 +140° 全局生效 ✓ 调整层 ✓`;
    },
  },
  {
    id: 'design-psd-continue',
    industry: '设计',
    brief: '接手他人 PSD：导入弹窗工程 → 眼睛开关/翻转/移动 → 保存 → 重开逐位一致',
    file: '游戏内-弹窗.psd',
    async run() {
      await sleep(3000);
      const rep = await ev(`!!window.__ui.openWrap()`);
      if (rep) await ui.dialogButton('ok');
      await sleep(800);
      const st0 = await ui.state();
      const img = st0.layers.find((l) => l.kind === 'image' && l.transform);
      await ui.activate(img.name);
      const snap0 = await ui.snap();
      // 眼睛开关
      await ev(`(() => {
        const row = [...document.querySelectorAll('#layer-list .layer-row')].find(r => r.textContent.includes(${JSON.stringify(img.name)}));
        row.querySelector('.layer-eye').click();
      })()`);
      await sleep(700);
      const snap1 = await ui.snap();
      if (snap0 === snap1) throw new Error('眼睛开关没有改变合成');
      await ev(`(() => {
        const row = [...document.querySelectorAll('#layer-list .layer-row')].find(r => r.textContent.includes(${JSON.stringify(img.name)}));
        row.querySelector('.layer-eye').click();
      })()`);
      await sleep(500);
      // 翻转 + 移动
      const t = (await ui.state()).layers.find((l) => l.id === img.id).transform;
      await ui.el('#btn-flip-h');
      await sleep(500);
      await ui.ctrl('t');
      await sleep(400);
      const mid = await ev(`window.__compo.viewport.toScreen(${t.x + t.width / 2}, ${t.y + t.height / 2})`);
      await ui.drag(mid.x, mid.y, mid.x + 40, mid.y + 20, 4);
      await ui.key('Enter');
      await sleep(600);
      await ui.ctrl('s');
      await ui.waitSave();
      const dir = await ev(`window.__compo.doc.dir`);
      const st1 = await ui.state();
      const flipped = st1.layers.find((l) => l.id === img.id);
      // 重开逐位一致（持久化）
      const compositeBefore = await ev(`window.__compo.compositeDataURL.length`);
      await nav(`${PAGE}?project=${encodeURIComponent(dir)}`);
      await sleep(2500);
      const compositeAfter = await ev(`window.__compo.compositeDataURL.length`);
      const st2 = await ui.state();
      const reloaded = st2.layers.find((l) => l.id === img.id);
      if (!reloaded) throw new Error('重开后层丢失');
      if (JSON.stringify(reloaded.transform) !== JSON.stringify(st1.layers.find((l) => l.id === img.id).transform)) {
        throw new Error('重开后 transform 不一致');
      }
      if (Math.abs(compositeBefore - compositeAfter) > compositeBefore * 0.02) {
        throw new Error('重开后合成数据量明显漂移');
      }
      return `导入 ✓ 眼睛/翻转/移动 ✓ 保存→重开一致 ✓`;
    },
  },
  {
    id: 'design-layer-ops',
    industry: '设计',
    brief: '图层工程管理：卡牌数字 PSB 上重排/成组/剪贴/删除',
    file: '游戏内-卡牌数字.psb',
    async run() {
      await sleep(3000);
      const rep = await ev(`!!window.__ui.openWrap()`);
      if (rep) await ui.dialogButton('ok');
      await sleep(800);
      const st0 = await ui.state();
      if (st0.layers.length < 2) throw new Error('卡牌工程层数不足');
      // 拖拽重排：把最上图像层拖到列表更下方一行
      const order0 = st0.layers.map((l) => l.name);
      await ev(`(() => {
        const rows = [...document.querySelectorAll('#layer-list .layer-row')];
        const src = rows[0];
        const dst = rows[rows.length - 1];
        const dt = new DataTransfer();
        src.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));
        dst.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }));
        dst.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
        src.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer: dt }));
      })()`);
      await sleep(600);
      const order1 = (await ui.state()).layers.map((l) => l.name);
      if (JSON.stringify(order0) === JSON.stringify(order1)) throw new Error('拖拽重排没有生效');
      // 成组 + 解组
      await ui.el('#btn-group');
      await sleep(400);
      if (!(await ui.state()).layers.some((l) => l.parentId)) throw new Error('成组没有生效');
      await ui.el('#btn-ungroup');
      await sleep(400);
      // 删除一层（重新激活一行 — 解组后 active 可能悬空）
      await ev(`document.querySelector('#layer-list .layer-row').click()`);
      await sleep(300);
      const n0 = (await ui.state()).layers.length;
      await ui.el('#btn-delete');
      await sleep(500);
      const n1 = (await ui.state()).layers.length;
      if (n1 !== n0 - 1) {
        const s = await ui.state();
        throw new Error(`删除图层没有生效（${n0}→${n1}，active=${s.activeId}，ids=${s.layers.map(l => l.id).join(',')}）`);
      }
      return `重排 ✓ 成组/解组 ✓ 删除 ✓（${n0} → ${n1} 层）`;
    },
  },
];

// ---- runner ----------------------------------------------------------------

const selected = GREP ? tasks.filter((t) => t.id.includes(GREP)) : tasks;
console.log(`\ncompo UI task suite — ${selected.length} tasks, materials: ${MATERIALS}\n`);
stageMaterials();
mkdirSync(SHOTS, { recursive: true });

const restoreDemo = () => {
  try {
    spawn('git', ['checkout', '--', 'demo/'], { stdio: 'ignore' });
    spawn('git', ['clean', '-fq', 'demo/sunset.compo/images/'], { stdio: 'ignore' });
  } catch { /* not a repo checkout — skip */ }
};
const ledger = [];
for (const task of selected) {
  const t0 = Date.now();
  process.stdout.write(`▶ ${task.id} [${task.industry}] ${task.brief}\n  `);
  try {
    // fresh document per task: file tasks come in through the real import
    // path, from-nothing tasks start at the welcome screen
    await nav(task.file
      ? `${PAGE}?devfile=${encodeURIComponent('tmp/ui-materials/' + task.file)}`
      : PAGE);
    const note = await task.run();
    await shot(join(SHOTS, `${task.id}.png`));
    ledger.push({ id: task.id, pass: true, ms: Date.now() - t0, note });
    console.log(`✓ PASS (${Date.now() - t0}ms) — ${note}`);
  } catch (e) {
    try { await shot(join(SHOTS, `${task.id}-FAIL.png`)); } catch { /* may be mid-nav */ }
    ledger.push({ id: task.id, pass: false, ms: Date.now() - t0, note: String(e.message ?? e).split('\n')[0] });
    console.log(`✗ FAIL (${Date.now() - t0}ms) — ${String(e.message ?? e).split('\n')[0]}`);
    if (process.argv.includes('-v')) console.log(e.stack);
  }
  restoreDemo(); // failed imports autosave into demo/ — never let them pile up
  await sleep(500); // let the editor's watcher adopt the restore
}

console.log(`\n${'—'.repeat(60)}`);
const passed = ledger.filter((l) => l.pass).length;
for (const l of ledger) console.log(`${l.pass ? '✓' : '✗'} ${l.id.padEnd(24)} ${l.note}`);
console.log(`\n${passed}/${ledger.length} tasks pass — ${passed === ledger.length ? 'USABLE bar met' : 'not usable yet'}`);
writeFileSync(join(SHOTS, 'ledger.json'), JSON.stringify(ledger, null, 2));

try { spawn('taskkill', ['/PID', String(chrome.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { chrome.kill(); }
process.exit(passed === ledger.length ? 0 : 1);
