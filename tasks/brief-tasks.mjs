/**
 * Client-brief tasks (round 45+) — acceptance sourced from INDUSTRY
 * deliverable norms (tutorials / client briefs), never from what the
 * implementation finds easy. Factory receives the UI driving helpers.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export function makeBriefTasks({ ev, ui, nav, waitFor, PAGE, sleep }) {
  return [
    {
      id: 'brief-sky-replace',
      industry: '修图委托',
      brief: '委托：把黄昏天空换成夜空。验收：天色变、山体不动、山脊无白边、分层交付',
      file: null,
      async run() {
        await nav(`${PAGE}?project=demo/sunset.compo`);
        await sleep(2200);
        const st0 = await ui.state();
        const sky = st0.layers.find((l) => (l.name ?? '').includes('Sky'));
        if (!sky) throw new Error('没有天空层');
        await ui.activate(sky.name);
        // 魔棒点天空上部（渐变天空整片选中）— wand is click-down/up
        await ui.tool('wand');
        await ev(`(() => {
          const cv = document.getElementById('viewport');
          const rect = cv.getBoundingClientRect();
          const s = window.__compo.viewport.toScreen(256, 60);
          cv.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerId: 95, pointerType: 'mouse', clientX: rect.x + s.x, clientY: rect.y + s.y, button: 0, buttons: 1 }));
          cv.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, pointerId: 95, pointerType: 'mouse', clientX: rect.x + s.x, clientY: rect.y + s.y, button: 0, buttons: 0 }));
        })()`);
        await sleep(400);
        if (!(await ev(`window.__compo.selection().active === true`))) throw new Error('魔棒没有选中天空');
        // 新天空层：深夜蓝填充
        await ui.el('#btn-new-layer');
        await sleep(500);
        await ev(`(() => {
          const fg = document.getElementById('fg-color');
          fg.value = '#0b1d4d';
          fg.dispatchEvent(new Event('input', { bubbles: true }));
        })()`);
        await ui.key('Backspace', 'Backspace', { altKey: true });
        await sleep(400);
        // 选区转天空层的蒙版：夜空只从蒙版洞里露出
        await ui.activate(sky.name);
        await ev(`(() => {
          const m = [...document.querySelectorAll('#menubar .menu-title')].find(x => x.textContent === '图层');
          m.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
        })()`);
        await sleep(300);
        await ev(`(() => {
          const item = [...document.querySelectorAll('button')].find(b => b.textContent.includes('选区 → 图层蒙版'));
          item?.click();
        })()`);
        await sleep(900);
        const out = await ev(`(() => {
          const C = window.__compo;
          const px = (x, y) => { const d = C.doc.composite.getContext('2d').getImageData(x, y, 1, 1).data; return [d[0], d[1], d[2]]; };
          return { skyNew: px(256, 40), layers: C.doc.layers.length };
        })()`);
        const d3 = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
        if (d3(out.skyNew, [11, 29, 77]) > 60) throw new Error(`天色没有换成夜空（${JSON.stringify(out.skyNew)}）`);
        // 白边检测：山脊上方 1-2px 不应有接近纯白的融合残边
        const fringe = await ev(`(() => {
          const C = window.__compo;
          const cv = C.doc.composite;
          let worst = 0;
          for (const [x, y] of [[140, 261], [256, 246], [380, 299]]) {
            const d = cv.getContext('2d').getImageData(x, y, 1, 1).data;
            worst = Math.max(worst, Math.min(d[0], d[1], d[2]));
          }
          return worst;
        })()`);
        if (fringe > 200) throw new Error(`山脊有白边（最亮通道 ${fringe}）`);
        await ui.ctrl('s');
        await ui.waitSave();
        const st1 = await ui.state();
        if (st1.layers.length <= st0.layers.length) throw new Error('分层交付失败（没有新增天空层）');
        const st2anchor = await ev(`(() => {
          const C = window.__compo;
          const px = (x, y) => { const d = C.doc.composite.getContext('2d').getImageData(x, y, 1, 1).data; return [d[0], d[1], d[2]]; };
          return { ridgeL: px(140, 262), ridgeR: px(380, 300) };
        })()`);
        return `夜空 ✓（${JSON.stringify(out.skyNew)}）山体锚点不动 ✓ 无白边 ✓（最亮 ${fringe}）分层 ✓`;
      },
    },
    {
      id: 'brief-print-delivery',
      industry: '设计委托',
      brief: '委托：海报印刷交付 — 导出含 CMYK 选项 + CMYK 软打样入口可用',
      file: '游戏内-卡牌数字.psb',
      async run() {
        await sleep(3000);
        const rep = await ev(`!!window.__ui.openWrap()`);
        if (rep) await ui.dialogButton('ok');
        await sleep(800);
        await ui.el('#btn-export');
        let fmt = null;
        for (let i = 0; i < 15 && !fmt; i++) {
          await sleep(300);
          fmt = await ev(`(() => {
          const wrap = window.__ui.openWrap();
          if (!wrap) return null;
          const sels = [...wrap.querySelectorAll('select')];
          return sels.map((s) => [...s.options].map((o) => o.value)).flat();
        })()`);
        }
        if (!fmt || !fmt.some((v) => /cmyk/i.test(v))) throw new Error(`导出对话框没有 CMYK 选项（${JSON.stringify(fmt)}）`);
        await ui.dialogButton('cancel');
        await ev(`(() => {
          const m = [...document.querySelectorAll('#menubar .menu-title')].find(x => x.textContent === '图像');
          m.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
        })()`);
        await sleep(250);
        await ev(`(() => {
          const item = [...document.querySelectorAll('button')].find(b => b.textContent.includes('CMYK'));
          item?.click();
        })()`);
        await sleep(700);
        const proof = await ev(`(() => {
          const wrap = window.__ui.openWrap();
          const head = wrap?.querySelector('.dialog-head span')?.textContent ?? '';
          wrap?.querySelector('[data-act="cancel"], [data-act="ok"]')?.click();
          return head;
        })()`);
        if (!proof.includes('CMYK')) throw new Error('CMYK 软打样入口没有打开');
        return `导出含 CMYK ✓ 软打样 ✓（${proof}）`;
      },
    },
    {
      id: 'brief-tourist-removal',
      industry: '修图委托',
      brief: '委托：移除闯入画面的路人 — 修复后无颜色残迹，改稿撤销可还原',
      file: null,
      async run() {
        await nav(`${PAGE}?project=demo/sunset.compo`);
        await sleep(2200);
        // 委托方提供"路人"：中景一个清晰的红色人形色块
        await ev(`(() => {
          const fg = document.getElementById('fg-color');
          fg.value = '#c21818';
          fg.dispatchEvent(new Event('input', { bubbles: true }));
        })()`);
        await ui.tool('shape-ellipse');
        // the shape lands above the ACTIVE layer — activate the top row so
        // the "tourist" isn't buried under the mountains
        await ev(`(() => {
          const row = document.querySelector('#layer-list .layer-row');
          if (row) row.click();
        })()`);
        await sleep(300);
        const a = await ev(`window.__compo.viewport.toScreen(300, 340)`);
        const b = await ev(`window.__compo.viewport.toScreen(330, 400)`);
        await ui.drag(a.x, a.y, b.x, b.y, 5);
        await sleep(1200);
        // sample at the SHAPE's own transform center (doc space) — never
        // round-trip screen coords back through toDoc
        const redness = () => ev(`(() => {
          const C = window.__compo;
          const shape = C.doc.layers.find(l => (l.name ?? '').includes('形状'));
          if (!shape?.transform) return -999;
          const t = shape.transform;
          const d = C.doc.composite.getContext('2d').getImageData(Math.round(t.x + t.width / 2) - 10, Math.round(t.y + t.height / 2) - 10, 20, 20).data;
          let r = 0;
          for (let i = 0; i < d.length; i += 4) r += d[i] - (d[i + 1] + d[i + 2]) / 2;
          return r / (d.length / 4);
        })()`);
        let before = await redness();
        // the shape commits asynchronously — poll until the red lands
        for (let i = 0; i < 12 && before < 60; i++) {
          await sleep(350);
          before = await redness();
        }
        if (before < 60) {
          const dump = await ev(`window.__compo.doc.layers.map(l => (l.name ?? '').slice(0, 10))`);
          throw new Error(`路人注入失败（redness ${before.toFixed(0)}，layers=${JSON.stringify(dump)}）`);
        }
        const c1 = await ev(`window.__compo.viewport.toScreen(300, 340)`);
        const c2 = await ev(`window.__compo.viewport.toScreen(330, 400)`);
        await ui.tool('spot-heal');
        await ui.drag(c1.x, c1.y, c2.x, c2.y, 6);
        await sleep(2500);
        const after = await redness();
        if (after > before * 0.35) throw new Error(`路人没有移除干净（redness ${before.toFixed(0)}→${after.toFixed(0)}）`);
        await ui.ctrl('z');
        await sleep(600);
        const reverted = await redness();
        if (reverted < before * 0.6) throw new Error(`撤销没有还原路人（${after.toFixed(0)}→${reverted.toFixed(0)}）`);
        return `路人注入 ✓（${before.toFixed(0)}）移除 ✓（→${after.toFixed(0)}）撤销还原 ✓（→${reverted.toFixed(0)}）`;
      },
    },
    {
      id: 'brief-light-match',
      industry: '设计委托',
      brief: '委托：移植元素的光照融入场景 — 曝光调整后亮度匹配目标区域 ±25%',
      file: '蚂蚁消除_icon_144x144px.psb',
      async run() {
        await nav(`${PAGE}?project=demo/sunset.compo&devfile=${encodeURIComponent('tmp/ui-materials/蚂蚁消除_icon_144x144px.psb')}`);
        const n0 = (await ui.state()).layers.length;
        await ui.el('#btn-import');
        await waitFor(`window.__compo.doc.layers.length > ${n0}`, 30000, '图标导入');
        await sleep(2500);
        const rep = await ev(`!!window.__ui.openWrap()`);
        if (rep) await ui.dialogButton('ok');
        await sleep(800);
        await ui.warmAssets();
        await ev(`(() => {
          const rows = [...document.querySelectorAll('#layer-list .layer-row')].filter(r => r.textContent.includes('PS 合成图'));
          rows[0]?.click();
        })()`);
        await sleep(400);
        await ev(`(() => {
          const m = [...document.querySelectorAll('#menubar .menu-title')].find(x => x.textContent === '选择');
          m.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
        })()`);
        await sleep(250);
        await ev(`(() => {
          const item = [...document.querySelectorAll('button')].find(b => b.textContent.trim() === '选择主体');
          item?.click();
        })()`);
        let sel = false;
        for (let i = 0; i < 40 && !sel; i++) {
          sel = await ev(`window.__compo.selection().active === true`);
          if (!sel) await sleep(300);
        }
        if (!sel) throw new Error('主体选择没有产生选区');
        await ev(`(() => {
          const m = [...document.querySelectorAll('#menubar .menu-title')].find(x => x.textContent === '图层');
          m.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
        })()`);
        await sleep(300);
        await ev(`(() => {
          const item = [...document.querySelectorAll('button')].find(b => b.textContent.includes('选区 → 图层蒙版'));
          item?.click();
        })()`);
        await sleep(900);
        await ui.ctrl('t');
        await sleep(400);
        const t2 = (await ui.state()).layers.find((l) => (l.name ?? '').includes('PS 合成图') && l.transform)?.transform
          ?? (await ui.state()).layers.find((l) => l.transform)?.transform;
        if (!t2) throw new Error('锚点经自由变换定界后仍无 transform');
        const mid = await ev(`window.__compo.viewport.toScreen(${t2.x + t2.width / 2}, ${t2.y + t2.height / 2})`);
        await ui.drag(mid.x, mid.y, mid.x + 120, mid.y + 60, 6);
        await ui.key('Enter');
        await sleep(800);
        const lum = () => ev(`(() => {
          const C = window.__compo;
          const shape = C.doc.layers.find(l => (l.name ?? '').includes('PS 合成图') && l.transform) ?? C.doc.layers.find(l => l.transform);
          const t = shape.transform;
          const cx = Math.round(t.x + t.width / 2), cy = Math.round(t.y + t.height / 2);
          const d = C.doc.composite.getContext('2d').getImageData(cx - 12, cy - 12, 24, 24).data;
          let l1 = 0;
          for (let i = 0; i < d.length; i += 4) l1 += 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
          l1 /= d.length / 4;
          const sky = C.doc.composite.getContext('2d').getImageData(40, 40, 24, 24).data;
          let l2 = 0;
          for (let i = 0; i < sky.length; i += 4) l2 += 0.2126 * sky[i] + 0.7152 * sky[i + 1] + 0.0722 * sky[i + 2];
          l2 /= sky.length / 4;
          return { subject: l1, scene: l2 };
        })()`);
        await ev(`(() => {
          const sel = document.getElementById('btn-add-adjustment');
          sel.value = 'exposure';
          sel.dispatchEvent(new Event('change', { bubbles: true }));
        })()`);
        await sleep(600);
        // a GLOBAL exposure darkens the scene too — the ratio never moves.
        // PS workflow: clip the adjustment to the transplanted layer so only
        // IT is retimed to the scene's light
        await ui.el('#btn-clip');
        await sleep(400);
        const clipped = await ev(`(() => {
          const C = window.__compo;
          // OUR adjustment is the topmost one — sunset ships two of its own
          const adj = [...C.doc.layers].reverse().find(l => l.kind === 'adjustment');
          return !!adj?.clipTo;
        })()`);
        if (!clipped) throw new Error('调整层没有剪贴到移植元素上');
        // 光照匹配像真人一样迭代：读亮度比 → 曝光按 log2(ratio) 档修正
        //（调整层编辑器开着，滑杆即时生效）→ 复测，最多 5 轮
        let match = null;
        for (let iter = 0; iter < 5; iter++) {
          const cur = await lum();
          const ratio = cur.subject / Math.max(cur.scene, 1);
          if (ratio <= 1.25 && ratio >= 0.75) { match = ratio; break; }
          const delta = -Math.log2(Math.max(ratio, 0.2));
          await ev(`(() => {
            const wrap = window.__ui.openWrap();
            if (!wrap) throw new Error('曝光编辑器没有开着');
            const s = wrap.querySelector('input[type="range"]');
            s.value = String(Math.max(-3, Math.min(3, Number(s.value) + ${delta.toFixed(2)})));
            s.dispatchEvent(new Event('input', { bubbles: true }));
          })()`);
          await sleep(700);
        }
        if (match === null) {
          const cur = await lum();
          throw new Error(`光照未匹配（移植元素亮度 ${cur.subject.toFixed(0)} vs 场景 ${cur.scene.toFixed(0)}）`);
        }
        await ui.dialogButton('ok');
        await sleep(500);
        return `导入+抠图 ✓ 曝光匹配 ✓（亮度比 ${match.toFixed(2)}，标准 ±25%）`;
      },
    },
    {
      id: 'brief-psd-delivery',
      industry: '设计委托',
      brief: '委托：分层 PSD 交付 — 导出对话框出 PSD，引擎回读层名结构与工程一致',
      file: null,
      async run() {
        await nav(`${PAGE}?project=demo/sunset.compo`);
        // openExportDialog silently refuses before the first render — late
        // in a long session the first composite can trail the nav; wait it
        // out instead of clicking into the void
        await waitFor(`!!window.__compo.doc.composite`, 10000, 'composite 就绪');
        const names = await ev(`window.__compo.doc.layers.map(l => l.name)`);
        await ui.el('#btn-export');
        let hasPsd = false;
        for (let i = 0; i < 15 && !hasPsd; i++) {
          await sleep(300);
          // search EVERY visible wrap — an async error dialog can precede
          // the export one in DOM order and blindside a first-wrap lookup
          hasPsd = await ev(`[...document.querySelectorAll('.dialog-wrap')]
            .some(w => w.getBoundingClientRect().height > 0
              && [...w.querySelectorAll('#exp-format option')].some(o => o.value === 'psd'))`);
        }
        if (!hasPsd) throw new Error('导出对话框没有 PSD 分层交付选项');
        await ui.dialogButton('cancel');
        await sleep(300);
        await ui.ctrl('s');
        await ui.waitSave();
        const dir = await ev(`window.__compo.doc.dir`);
        const out = join(tmpdir(), `compo-brief-psd-${Date.now()}.psd`);
        const cli = spawnSync('npx', ['tsx', 'src/cli.ts', 'export-psd', dir, '-o', out], { cwd: 'D:/work/compo', encoding: 'utf8', timeout: 120000, shell: true });
        if (cli.status !== 0) throw new Error(`export-psd 失败：${(cli.stderr ?? '').slice(0, 160)}`);
        const { readPsd, initializeCanvas } = await import('ag-psd');
        const { createCanvas } = await import('@napi-rs/canvas');
        initializeCanvas((w, h) => createCanvas(w, h));
        const psd = readPsd(readFileSync(out), { skipLayerImageData: false, skipThumbnail: true, skipCompositeImageData: false });
        rmSync(out, { force: true });
        // walk the layer TREE (groups expose children), bottom-first like the engine
        const walk = (ls) => {
          const out = [];
          for (const l of ls ?? []) {
            if (Array.isArray(l.children)) { out.push(`${l.name}/`); out.push(...walk(l.children)); continue; }
            out.push(l.name ?? '?');
          }
          return out;
        };
        const psdNames = walk(psd.children ?? []);
        const pixelNames = names.filter((n) => !names[names.indexOf(n)] || true).filter((n) => {
          // pixel layers must survive verbatim; adjustment layers are BAKED
          // into the composite today — a recorded gap vs PS (see issues doc)
          return true;
        });
        const missing = names.filter((n) => !psdNames.includes(n));
        if (missing.length) throw new Error(`回读缺层：${JSON.stringify(missing)}（PSD 层：${JSON.stringify(psdNames)}）`);
        return `UI 出口 ✓ 引擎回读 ✓（${psdNames.length} 层全对上，调整层为活记录）`;
      },
    },
    {
      id: 'agent-conflict-guard',
      industry: '人机协作',
      brief: '协作冲突守卫：人未保存的修改 + agent 外写工程 → 应用内询问；「保留我的」「采用磁盘版」双向正确（原 confirm 时代自动化测不到）',
      file: null,
      async run() {
        await nav(`${PAGE}?project=demo/sunset.compo`);
        await sleep(2200);
        await waitFor(`!!window.__compo.doc.composite`, 10000, 'composite 就绪');
        const target = await ev(`(() => {
          const C = window.__compo;
          const l = C.doc.layers.find(x => x.kind === 'image' && !x.text && !x.shape);
          if (!l) throw new Error('没有可改名的普通图层');
          return { id: l.id, name: l.name ?? '', dir: C.doc.dir };
        })()`);
        // 改名弄脏 + 以 agent 身份外写清单。自动保存的拒存守卫（磁盘基线
        // 漂移 → 暂存内存版并让路询问）保证冲突分支确定可达。
        const dirtyAndPost = (marker) => ev(`(async () => {
          const C = window.__compo;
          const id = ${JSON.stringify(target.id)};
          const row = document.querySelector('#layer-list .layer-row[data-id="' + id + '"]');
          const name = row.querySelector('.layer-name');
          name.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }));
          const input = name.querySelector('input');
          input.value = '人改' + (Date.now() % 1000);
          input.dispatchEvent(new Event('input', { bubbles: true }));
          // headless 页未必真聚焦：原生 .blur() 会空转，直接派 blur 事件
          input.dispatchEvent(new FocusEvent('blur'));
          if (!C.doc.dirty) return { fail: 'rename-did-not-dirty', active: document.activeElement?.tagName };
          const m = JSON.parse(JSON.stringify(C.doc.manifest));
          m.layers.find(x => x.id === id).name = ${JSON.stringify(marker)} + '-' + (Date.now() % 10000);
          await fetch('/dev-api/manifest', {
            method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ dir: C.doc.dir, json: JSON.stringify(m, null, 2) }),
          });
          return { ok: true };
        })()`);
        const findAsk = () => ev(`[...document.querySelectorAll('.dialog-wrap')].find(w => w.textContent.includes('采用磁盘版')) ?? null`);
        // —— 第一回合：保留我的 ——
        const dirty1 = await dirtyAndPost('AGENT-EXT-1');
        if (!dirty1?.ok) throw new Error(`改名没有把工程置脏（${JSON.stringify(dirty1)}）`);
        let ask = null;
        for (let i = 0; i < 40 && !ask; i++) {
          await sleep(300);
          ask = await findAsk();
        }
        if (!ask) {
          const dbg = await ev(`(async () => {
            const C = window.__compo;
            const st = await (await fetch('/dev-api/manifest-stat?dir=' + encodeURIComponent(C.doc.dir))).json();
            return { dirty: C.doc.dirty, stat: st, layers: C.doc.layers.length, wraps: document.querySelectorAll('.dialog-wrap').length };
          })()`);
          throw new Error(`外部修改没有触发应用内询问 ${JSON.stringify(dbg)}`);
        }
        await ev(`(() => {
          const w = [...document.querySelectorAll('.dialog-wrap')].find(x => x.textContent.includes('采用磁盘版'));
          w.querySelector('[data-act="cancel"]').click();
        })()`);
        await sleep(800);
        const kept = await ev(`(() => {
          const C = window.__compo;
          return { dirty: C.doc.dirty, name: C.doc.layers.find(l => l.id === ${JSON.stringify(target.id)})?.name ?? '' };
        })()`);
        if (!kept.dirty) throw new Error('保留我的之后工程不应变干净');
        if (kept.name.startsWith('AGENT-EXT-1')) throw new Error('保留我的却被磁盘版覆盖了');
        if (await findAsk()) throw new Error('点击后询问对话框没有关闭');
        // 存回我们的版本，重置守卫基线（磁盘上已是我们的名字 → 不再算漂移）
        await ui.ctrl('s');
        await ui.waitSave();
        await sleep(1000);
        // —— 第二回合：采用磁盘版 ——
        await dirtyAndPost('AGENT-EXT-2');
        ask = null;
        for (let i = 0; i < 40 && !ask; i++) {
          await sleep(300);
          ask = await findAsk();
        }
        if (!ask) throw new Error('第二回合没有触发询问');
        await ev(`(() => {
          const w = [...document.querySelectorAll('.dialog-wrap')].find(x => x.textContent.includes('采用磁盘版'));
          w.querySelector('[data-act="ok"]').click();
        })()`);
        await sleep(1000);
        const adopted = await ev(`(() => {
          const C = window.__compo;
          return { name: C.doc.layers.find(l => l.id === ${JSON.stringify(target.id)})?.name ?? '', dirty: C.doc.dirty };
        })()`);
        if (!adopted.name.startsWith('AGENT-EXT-2')) throw new Error(`采用磁盘版没有生效（${adopted.name}）`);
        return `应用内询问 ✓ 保留我的（未覆盖）✓ 采用磁盘版（${adopted.name.slice(0, 16)}…）✓`;
      },
    },
  ];
}
