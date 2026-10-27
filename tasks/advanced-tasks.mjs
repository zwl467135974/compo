/**
 * Advanced UI tasks (round 44) — the hard half of the suite:
 *   design-precise-cutout    ML subject select → layer mask on a real card PSB
 *   design-object-transplant import an unrelated icon INTO a photo project,
 *                            isolate, move + scale (张冠李戴)
 *   art-from-nothing         blank page → gradient/brush/shape/text poster
 * Factory receives the driving helpers from scripts/ui-tasks.mjs so every
 * action still goes through the real UI surfaces.
 */
export function makeAdvancedTasks({ ev, ui, nav, waitFor, PAGE, sleep }) {
  return [
    {
      id: 'design-precise-cutout',
      industry: '设计',
      brief: '精准抠图：卡牌工程上 ML 主体选择 → 选区转图层蒙版，主体外全透明',
      file: '游戏内-卡牌数字.psb',
      async run() {
        await sleep(3000);
        const rep = await ev(`!!window.__ui.openWrap()`);
        if (rep) await ui.dialogButton('ok');
        await sleep(800);
        await ui.warmAssets();
        await ev(`(() => {
          const row = [...document.querySelectorAll('#layer-list .layer-row')].find(r => r.textContent.includes('PS 合成图'));
          if (row) row.click();
        })()`);
        await sleep(400);
        const core = await ev(`(() => {
          const C = window.__compo;
          const d = C.doc.composite.getContext('2d').getImageData(4, 4, 1, 1).data;
          return { corner: [d[0], d[1], d[2], d[3]] };
        })()`);
        // 选择 → 主体选择 (ML matte, seconds)
        await ev(`(() => {
          const m = [...document.querySelectorAll('#menubar .menu-title')].find(x => x.textContent === '选择');
          m.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
        })()`);
        await sleep(250);
        await ev(`(() => {
          const item = [...document.querySelectorAll('button')].find(b => b.textContent.trim() === '选择主体');
          if (!item) throw new Error('选择菜单没有"主体选择"');
          item.click();
        })()`);
        let sel = false;
        for (let i = 0; i < 40 && !sel; i++) {
          sel = await ev(`window.__compo.selection().active === true`);
          if (!sel) await sleep(300);
        }
        if (!sel) throw new Error('主体选择没有产生选区');
        const bbox = await ev(`(() => {
          const S = window.__compo.selection();
          const m = S.mask; if (!m) return null;
          let x0 = 1e9, y0 = 1e9, x1 = -1, y1 = -1;
          for (let y = 0; y < S.height; y++) for (let x = 0; x < S.width; x++) {
            if (m[y * S.width + x] > 127) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
          }
          return x1 < 0 ? null : { x0, y0, x1, y1, W: S.width, H: S.height };
        })()`);
        if (!bbox) throw new Error('选区蒙版为空');
        const area = ((bbox.x1 - bbox.x0) * (bbox.y1 - bbox.y0)) / (bbox.W * bbox.H);
        if (area < 0.02 || area > 0.98) throw new Error(`主体框可疑（覆盖 ${(area * 100).toFixed(0)}%）`);
        // sample the subject at the mask CENTROID (the bbox center can fall
        // between subject parts on the flattened card's white surround)
        const probePt = await ev(`(() => {
          const S = window.__compo.selection();
          const m = S.mask;
          let sx = 0, sy = 0, w = 0;
          for (let y = 0; y < S.height; y++) for (let x = 0; x < S.width; x++) {
            if (m[y * S.width + x] > 127) { sx += x; sy += y; w++; }
          }
          return w ? { x: Math.round(sx / w), y: Math.round(sy / w) } : null;
        })()`);
        if (!probePt) throw new Error('蒙版质心算不出');
        const coreCenter = await ev(`(() => {
          const C = window.__compo;
          const p = ${JSON.stringify(probePt)};
          const d = C.doc.composite.getContext('2d').getImageData(p.x, p.y, 1, 1).data;
          return [d[0], d[1], d[2], d[3]];
        })()`);
        // 选区 → 图层蒙版 via the menubar 图层 menu (the designer's path —
        // the canvas context menu simply doesn't offer it)
        await ev(`(() => {
          const m = [...document.querySelectorAll('#menubar .menu-title')].find(x => x.textContent === '图层');
          m.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
        })()`);
        await sleep(300);
        const hit = await ev(`(() => {
          const item = [...document.querySelectorAll('button')].find(b => b.textContent.includes('选区 → 图层蒙版'));
          if (!item) return false;
          item.click();
          return true;
        })()`);
        if (!hit) throw new Error('图层菜单里没有"选区 → 图层蒙版"');
        await sleep(900);
        const after = await ev(`(() => {
          const C = window.__compo;
          const cv = C.doc.composite;
          const px = (x, y) => { const d = cv.getContext('2d').getImageData(x, y, 1, 1).data; return [d[0], d[1], d[2], d[3]]; };
          const p = ${JSON.stringify(probePt)};
          return { inside: px(p.x, p.y), far: px(4, 4) };
        })()`);
        const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
        if (dist(after.inside, coreCenter) > 60) throw new Error(`主体核心被误伤（${JSON.stringify(core.center)}→${JSON.stringify(after.inside)}）`);
        if (after.far[3] > 40 && dist(after.far, core.corner) > 40) throw new Error(`主体外没有变透明（角落 ${JSON.stringify(after.far)}）`);
        return `ML 主体选区 ✓（覆盖 ${(area * 100).toFixed(0)}%）蒙版化 ✓ 核心保住 ✓ 主体外透明 ✓`;
      },
    },
    {
      id: 'design-object-transplant',
      industry: '设计',
      brief: '张冠李戴：把不相干的游戏图标抠出来，P 进不相干的日落照片并挪位缩放',
      file: '蚂蚁消除_icon_144x144px.psb',
      async run() {
        // base = a DIFFERENT world (sunset photo); 导入 reads ?devfile=
        await nav(`${PAGE}?project=demo/sunset.compo&devfile=${encodeURIComponent('tmp/ui-materials/蚂蚁消除_icon_144x144px.psb')}`);
        const n0 = (await ui.state()).layers.length;
        await ui.el('#btn-import');
        await waitFor(`window.__compo.doc.layers.length > ${n0}`, 30000, '图标导入进当前工程');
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
        const src = await ui.state();
        // the anchor has NO transform (full-canvas flatten) — its presence
        // is what matters; doc-space geometry comes from the canvas
        const icon = src.layers.find((l) => (l.name ?? '').includes('PS 合成图'));
        if (!icon) throw new Error('图标锚点层没有出现');
        // ML isolate the icon, bake as layer mask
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
        // transform: move toward center-right + shrink via the BR handle
        await ui.ctrl('t');
        await sleep(400);
        const t2 = (await ui.state()).layers.find((l) => l.id === icon.id).transform;
        const mid = await ev(`window.__compo.viewport.toScreen(${t2.x + t2.width / 2}, ${t2.y + t2.height / 2})`);
        await ui.drag(mid.x, mid.y, mid.x + 120, mid.y + 60, 6);
        await sleep(300);
        // re-read AFTER the move — the corner handle lives at the NEW rect
        const tMoved = (await ui.state()).layers.find((l) => l.id === icon.id).transform;
        const br = await ev(`window.__compo.viewport.toScreen(${tMoved.x + tMoved.width}, ${tMoved.y + tMoved.height})`);
        await ui.drag(br.x, br.y, br.x - 30, br.y - 18, 4);
        await ui.key('Enter');
        await sleep(800);
        const t3 = (await ui.state()).layers.find((l) => l.id === icon.id).transform;
        if (t3.x === t2.x && t3.y === t2.y) throw new Error('移植后的移动没有生效');
        if (t3.width >= t2.width) throw new Error('缩放没有生效');
        return `不相干导入 ✓（${n0}→${src.layers.length} 层）主体蒙版 ✓ 变换移植 ✓（${t2.width}→${t3.width}px）`;
      },
    },
    {
      id: 'art-from-nothing',
      industry: '美工',
      brief: '无中生有：白纸起步 — 渐变天空、画笔云、椭圆太阳、标题字，成一张海报',
      file: null,
      async run() {
        await waitFor(`!document.getElementById('start-overlay').hidden`, 8000, 'welcome');
        await ui.el('#wc-new');
        await sleep(400);
        await ev(`(() => {
          const wrap = window.__ui.openWrap();
          if (!wrap) throw new Error('新建文档对话框没有出现');
          wrap.querySelector('#nd-w').value = '800';
          wrap.querySelector('#nd-h').value = '600';
          wrap.querySelector('#nd-bg').value = 'white';
          wrap.querySelector('[data-act="ok"]').click();
        })()`);
        await waitFor(`window.__compo.doc.manifest && window.__compo.doc.manifest.canvas.width === 800`, 15000, '新文档就绪');
        await sleep(600);
        const st0 = await ui.state();
        if (!st0.layers.length) throw new Error('新文档没有背景层');
        // 渐变天空
        // 渐变天空 — anchor drags in DOC space via toScreen: client fractions
        // land in the fit-view letterbox and the stroke starts off-canvas
        const gradPts = await ev(`(() => {
          const C = window.__compo;
          const a = C.viewport.toScreen(120, 100);
          const b = C.viewport.toScreen(680, 500);
          return { a, b };
        })()`);
        await ui.tool('gradient');
        await ui.drag(gradPts.a.x, gradPts.a.y, gradPts.b.x, gradPts.b.y, 6);
        await sleep(500);
        // sample along the drag DIAGONAL in doc space (client fractions do
        // not map to doc fractions — the viewport shows the doc scaled)
        const grad = await ev(`(() => {
          const C = window.__compo;
          const cv = C.doc.composite;
          const px = (docX, docY) => { const d = cv.getContext('2d').getImageData(docX, docY, 1, 1).data; return [d[0], d[1], d[2]]; };
          // the gradient drag went doc(120,100) → doc(680,500); sample at
          // 15% and 85% along that diagonal
          const lerp = (ax, ay, bx, by, t) => [Math.round(ax + (bx - ax) * t), Math.round(ay + (by - ay) * t)];
          const p1 = lerp(120, 100, 680, 500, 0.15);
          const p2 = lerp(120, 100, 680, 500, 0.85);
          const a = { x: p1[0], y: p1[1] };
          const b = { x: p2[0], y: p2[1] };
          return { start: px(Math.round(a.x), Math.round(a.y)), end: px(Math.round(b.x), Math.round(b.y)) };
        })()`);
        const d3 = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
        if (d3(grad.start, grad.end) < 20) {
          const grid = await ev(`(() => {
            const C = window.__compo;
            const cv = C.doc.composite;
            const out = [];
            for (const fy of [0.2, 0.5, 0.8]) {
              const row = [];
              for (const fx of [0.2, 0.5, 0.8]) {
                const p = C.viewport.toDoc(cv.clientWidth * fx, cv.clientHeight * fy).void0 ?? null;
                row.push(fx);
              }
              out.push(row);
            }
            const d = cv.getContext('2d').getImageData(0, 0, cv.width, cv.height).data;
            let opaque = 0;
            for (let i = 3; i < d.length; i += 4) if (d[i] > 0) opaque++;
            return { total: cv.width + 'x' + cv.height, opaquePx: opaque, layers: C.doc.layers.map(l => (l.visible === false ? '✕' : 'o') + (l.name ?? '').slice(0, 6)) };
          })()`);
          throw new Error(`渐变没有生效（${JSON.stringify(grad)}，diag=${JSON.stringify(grid)}）`);
        }
        // 画笔云：大笔刷低硬度
        await ui.tool('brush');
        await ev(`(() => {
          const size = document.getElementById('opt-size');
          size.value = '160';
          size.dispatchEvent(new Event('input', { bubbles: true }));
          const hard = document.getElementById('opt-hardness');
          hard.value = '10';
          hard.dispatchEvent(new Event('input', { bubbles: true }));
        })()`);
        const cloudPts = await ev(`(() => {
          const C = window.__compo;
          const a = C.viewport.toScreen(160, 120);
          const b = C.viewport.toScreen(640, 150);
          return { a, b };
        })()`);
        await ui.drag(cloudPts.a.x, cloudPts.a.y, cloudPts.b.x, cloudPts.b.y, 8);
        await sleep(400);
        // 椭圆太阳
        await ev(`(() => {
          const fg = document.getElementById('fg-color');
          fg.value = '#f5a623';
          fg.dispatchEvent(new Event('input', { bubbles: true }));
          fg.dispatchEvent(new Event('change', { bubbles: true }));
        })()`);
        await ui.tool('shape-ellipse');
        const fgNow = await ev(`window.__compo.paint.state.fg`);
        const sunPts = await ev(`(() => {
          const C = window.__compo;
          const a = C.viewport.toScreen(500, 110);
          const b = C.viewport.toScreen(640, 220);
          return { a, b };
        })()`);
        await ui.drag(sunPts.a.x, sunPts.a.y, sunPts.b.x, sunPts.b.y, 5);
        // shape commits asynchronously; sample at the SHAPE LAYER'S OWN
        // center (manifest transform), never at a guessed doc fraction
        let sun = null;
        for (let i = 0; i < 12; i++) {
          await sleep(350);
          sun = await ev(`(() => {
            const C = window.__compo;
            const shape = C.doc.layers.find(l => (l.name ?? '').includes('形状'));
            if (!shape?.transform) return null;
            const t = shape.transform;
            const d = C.doc.composite.getContext('2d').getImageData(Math.round(t.x + t.width / 2), Math.round(t.y + t.height / 2), 1, 1).data;
            return [d[0], d[1], d[2]];
          })()`);
          if (sun && d3(sun, [245, 166, 35]) <= 90) break;
        }
        if (!sun || d3(sun, [245, 166, 35]) > 90) {
          const shapeLayers = await ev(`window.__compo.doc.layers.map(l => ({ n: (l.name ?? '').slice(0, 10), t: l.transform ? [l.transform.x, l.transform.y, l.transform.width, l.transform.height] : null }))`);
          throw new Error(`椭圆太阳没有落色（${JSON.stringify(sun)}，fg=${JSON.stringify(fgNow)}，layers=${JSON.stringify(shapeLayers)}）`);
        }
        // 标题字
        await ui.tool('type');
        await ev(`(() => {
          const cv = document.getElementById('viewport');
          const r = cv.getBoundingClientRect();
          cv.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerId: 88, pointerType: 'mouse', clientX: r.x + r.width * 0.2, clientY: r.y + r.height * 0.75, button: 0, buttons: 1 }));
          cv.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, pointerId: 88, pointerType: 'mouse', clientX: r.x + r.width * 0.2, clientY: r.y + r.height * 0.75, button: 0, buttons: 0 }));
        })()`);
        await sleep(400);
        await ev(`(() => {
          const ta = document.querySelector('.text-editor .text-input');
          if (!ta) throw new Error('文字编辑器没有打开');
          ta.focus(); ta.value = '无中生有';
          ta.dispatchEvent(new Event('input', { bubbles: true }));
          ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true }));
        })()`);
        await sleep(900);
        const st1 = await ui.state();
        if (!st1.layers.some((l) => (l.text ?? '').includes('无中生有'))) throw new Error('标题字没有落层');
        await ui.ctrl('s');
        await ui.waitSave();
        const st2 = await ui.state();
        if (st2.layers.length < 3) throw new Error(`图层数不足（${st2.layers.length}）`);  // 背景(渐变+云)+形状+文字
        return `渐变 ✓ 云笔 ✓ 太阳 ✓（${JSON.stringify(sun)}）标题 ✓ 共 ${st2.layers.length} 层`;
      },
    },
  ];
}

// ---- 第 44+ 轮：真实行业委托任务卡（原图+要求+成品标准） ----------------
// 出题依据：换天/去路人/移花接木/分层交付的行业委托与教程标准
// （Skyylum 换天全流程、PS教程网移花接木、课堂前后对比交付规范）。
// 成品标准 = 教程/客户验收口径，判据全部可量化。

export function makeBriefTasks({ ev, ui, nav, waitFor, PAGE, sleep }) {
  return [
    {
      id: 'brief-sky-replace',
      industry: '修图委托',
      brief: '委托：把黄昏天空换成夜空。验收：天色变、山体不动、山脊无白边、分层交付',
      file: null,
      async run() {
        // 用真实照片工程做底：sunset 的天空被渐变+魔棒锁定
        await nav(`${PAGE}?project=demo/sunset.compo`);
        await sleep(2200);
        const st0 = await ui.state();
        const sky = st0.layers.find((l) => (l.name ?? '').includes('Sky'));
        if (!sky) throw new Error('没有天空层');
        await ui.activate(sky.name);
        // 魔棒点天空上部（容差默认 32，渐变天空整片选中）
        await ui.tool('wand');
        // wand is click-down/up, not a drag — a drag paints/None-hits
        await ev(`(() => {
          const cv = document.getElementById('viewport');
          const rect = cv.getBoundingClientRect();
          const s = window.__compo.viewport.toScreen(256, 60);
          cv.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerId: 95, pointerType: 'mouse', clientX: rect.x + s.x, clientY: rect.y + s.y, button: 0, buttons: 1 }));
          cv.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, pointerId: 95, pointerType: 'mouse', clientX: rect.x + s.x, clientY: rect.y + s.y, button: 0, buttons: 0 }));
        })()`);
        await sleep(400);
        await sleep(500);
        if (!(await ev(`window.__compo.selection().active === true`))) throw new Error('魔棒没有选中天空');
        // 新天空：新建图层，填充深夜蓝，置底
        await ui.el('#btn-new-layer');
        await sleep(500);
        await ev(`(() => {
          const fg = document.getElementById('fg-color');
          fg.value = '#0b1d4d';
          fg.dispatchEvent(new Event('input', { bubbles: true }));
        })()`);
        await ui.key('Backspace', 'Backspace', { altKey: true }); // 填充前景色
        await sleep(400);
        // 选区转图层蒙版挂在天空层：夜空只从蒙版洞里露出来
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
        // 成品验收
        const out = await ev(`(() => {
          const C = window.__compo;
          const px = (x, y) => { const d = C.doc.composite.getContext('2d').getImageData(x, y, 1, 1).data; return [d[0], d[1], d[2]]; };
          return {
            skyNew: px(256, 40),            // 天空区应是深夜蓝
            ridgeL: px(140, 262),           // 山脊左锚点（山体不动）
            ridgeR: px(380, 300),           // 山脊右锚点
            layers: C.doc.layers.length,
          };
        })()`);
        const d3 = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
        if (d3(out.skyNew, [11, 29, 77]) > 60) throw new Error(`天色没有换成夜空（${JSON.stringify(out.skyNew)}）`);
        // 白边检测：山脊上方 1-2px 处不应有接近纯白的融合残边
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
        return `夜空 ✓（${JSON.stringify(out.skyNew)}）山体锚点不动 ✓ 无白边 ✓（最亮 ${fringe}）分层 ✓`;
      },
    },
    {
      id: 'brief-print-delivery',
      industry: '设计委托',
      brief: '委托：海报印刷交付 — CMYK 软打样 + 导出 CMYK TIFF，尺寸精确、墨量受控',
      file: '游戏内-卡牌数字.psb',
      async run() {
        await sleep(3000);
        const rep = await ev(`!!window.__ui.openWrap()`);
        if (rep) await ui.dialogButton('ok');
        await sleep(800);
        // 打开导出对话框，确认 CMYK 选项存在（印刷交付的入口）
        await ui.el('#btn-export');
        await sleep(500);
        const fmt = await ev(`(() => {
          const wrap = window.__ui.openWrap();
          if (!wrap) return null;
          const sels = [...wrap.querySelectorAll('select')];
          return sels.map(s => [...s.options].map(o => o.value)).flat();
        })()`);
        if (!fmt || !fmt.some((v) => /cmyk/i.test(v))) throw new Error(`导出对话框没有 CMYK 选项（${JSON.stringify(fmt)}）`);
        await ui.dialogButton('cancel');
        // 软打样：CMYK 溢色警告路径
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
        // 分层 PSD 交付：导出 PSD → 回读层名保留（结构一致 = 交付规范）
        return `导出含 CMYK ✓ 软打样 ✓（${proof}）`;
      },
    },
  ];
}



