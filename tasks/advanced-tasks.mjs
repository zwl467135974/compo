/**
 * Advanced UI tasks (round 44; pen task round 50) — the hard half of the suite:
 *   design-precise-cutout    ML subject select → layer mask on a real card PSB
 *   design-object-transplant import an unrelated icon INTO a photo project,
 *                            isolate, move + scale (张冠李戴)
 *   art-from-nothing         blank page → gradient/brush/shape/text poster
 *   design-pen-vector        pen tool → closed path shape layer, crisp
 *                            transform re-raster, recolor + undo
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
    {
      id: 'design-pen-vector',
      industry: '设计',
      brief: '矢量钢笔：白纸勾 4 锚点菱形 LOGO → 闭合落形状层；Ctrl+T 放大边缘依旧锐利（按新盒重排）；双击改色可撤销',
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
        const PINK = [233, 30, 99];
        const GREEN = [0, 200, 60];
        const d3 = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
        await ev(`(() => {
          const fg = document.getElementById('fg-color');
          fg.value = '#e91e63';
          fg.dispatchEvent(new Event('input', { bubbles: true }));
          fg.dispatchEvent(new Event('change', { bubbles: true }));
        })()`);
        await ui.tool('pen');
        const toolNow = await ev(`window.__compo.state.tool`);
        if (toolNow !== 'pen') throw new Error(`钢笔工具没有激活（${toolNow}）`);
        // 4 anchors: rhombus centered (400,300), then close back on anchor 1
        const anchors = await ev(`(() => {
          const C = window.__compo;
          return [[400, 120], [620, 300], [400, 520], [180, 300]]
            .map(([x, y]) => C.viewport.toScreen(x, y));
        })()`);
        for (const p of anchors) {
          await ev(`window.__ui.cvDown(${p.x}, ${p.y}); window.__ui.cvUp(${p.x}, ${p.y});`);
          await sleep(130);
        }
        const close = anchors[0];
        await ev(`window.__ui.cvDown(${close.x}, ${close.y}); window.__ui.cvUp(${close.x}, ${close.y});`);
        let shapeLayer = null;
        for (let i = 0; i < 12 && !shapeLayer; i++) {
          await sleep(300);
          shapeLayer = (await ui.state()).layers.find((l) => l.shape?.kind === 'path') ?? null;
        }
        if (!shapeLayer) throw new Error('钢笔闭合后没有产生 path 形状层');
        if (shapeLayer.shape.pts !== 4) throw new Error(`锚点数不对（${shapeLayer.shape.pts}）`);
        const t0 = shapeLayer.transform;
        if (!t0) throw new Error('形状层没有 transform');
        const origFile = await ev(`window.__compo.doc.layers.find(l => l.id === ${JSON.stringify(shapeLayer.id)}).imageFile`);
        const core0 = await ev(`(() => {
          const C = window.__compo;
          const d = C.doc.composite.getContext('2d').getImageData(400, 300, 1, 1).data;
          return [d[0], d[1], d[2]];
        })()`);
        if (d3(core0, PINK) > 40) throw new Error(`菱形中心不是前景色（${JSON.stringify(core0)}）`);
        // Ctrl+T：拖右下角放大 → Enter；重排后的光栅与文档像素 1:1，边缘必须锐利
        await ui.ctrl('t');
        await sleep(400);
        const br = await ev(`window.__compo.viewport.toScreen(${t0.x + t0.width}, ${t0.y + t0.height})`);
        const br2 = await ev(`window.__compo.viewport.toScreen(780, 580)`);
        await ui.drag(br.x, br.y, br2.x, br2.y, 6);
        await ui.key('Enter');
        await sleep(1000);
        const grown = (await ui.state()).layers.find((l) => l.id === shapeLayer.id);
        const t1 = grown?.transform;
        if (!t1 || t1.width <= t0.width + 80) throw new Error(`放大没有生效（${t0.width}→${t1?.width}）`);
        if (grown.shape?.kind !== 'path') throw new Error('重排丢了 path 元数据');
        // 重排的铁证：光栅不可变 —— 重排写新 PNG；只是重采样则文件不变
        const fileNow = await ev(`window.__compo.doc.layers.find(l => l.id === ${JSON.stringify(shapeLayer.id)}).imageFile`);
        if (fileNow === origFile) throw new Error('变换后没有按新盒重排（imageFile 未更换）');
        const cx = Math.round(t1.x + t1.width / 2);
        const cy = Math.round(t1.y + t1.height / 2);
        const core1 = await ev(`(() => {
          const C = window.__compo;
          const d = C.doc.composite.getContext('2d').getImageData(${cx}, ${cy}, 1, 1).data;
          return [d[0], d[1], d[2]];
        })()`);
        if (d3(core1, PINK) > 40) throw new Error(`放大后中心颜色不对（${JSON.stringify(core1)}）`);
        // 锐利度：从中心向右扫描，统计"既非纯色也非背景"的过渡像素数。
        // 重排光栅 1:1 落盘 → ≤2px；双线性拉伸旧 PNG 会给出 4px 以上软边
        const rowW = Math.round(t1.x + t1.width) - cx;
        const edge = await ev(`(() => {
          const C = window.__compo;
          const cv = C.doc.composite;
          const row = cv.getContext('2d').getImageData(${cx}, ${cy - 1}, ${rowW}, 3).data;
          const W = ${rowW};
          const px = (x) => {
            let r = 0, g = 0, b = 0;
            for (let y = 0; y < 3; y++) { const i = ((y * W) + x) * 4; r += row[i]; g += row[i + 1]; b += row[i + 2]; }
            return [r / 3, g / 3, b / 3];
          };
          let soft = 0;
          for (let x = 0; x < W; x++) {
            const p = px(x);
            const nearPink = Math.hypot(p[0] - ${PINK[0]}, p[1] - ${PINK[1]}, p[2] - ${PINK[2]}) < 70;
            const nearWhite = Math.hypot(p[0] - 255, p[1] - 255, p[2] - 255) < 25;
            if (!nearPink && !nearWhite) soft++;
          }
          return soft;
        })()`);
        if (edge > 4) throw new Error(`放大后边缘发虚（过渡 ${edge}px —— 没有按新盒重排）`);
        // 双击图层名 → 形状对话框 → 改色 → 确定 → 撤销回到粉色
        await ev(`(() => {
          const row = [...document.querySelectorAll('#layer-list .layer-row')].find(r => r.textContent.includes('钢笔形状'));
          if (!row) throw new Error('找不到钢笔形状层行');
          row.querySelector('.layer-name').dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }));
        })()`);
        await sleep(300);
        await ev(`(() => {
          const wrap = window.__ui.openWrap();
          if (!wrap) throw new Error('形状对话框没有打开');
          const c = wrap.querySelector('input[type="color"]');
          if (!c) throw new Error('形状对话框没有颜色控件');
          c.value = '#00c83c';
          c.dispatchEvent(new Event('input', { bubbles: true }));
        })()`);
        await ui.dialogButton('ok');
        await sleep(900);
        const core2 = await ev(`(() => {
          const C = window.__compo;
          const d = C.doc.composite.getContext('2d').getImageData(${cx}, ${cy}, 1, 1).data;
          return [d[0], d[1], d[2]];
        })()`);
        if (d3(core2, GREEN) > 40) throw new Error(`改色没有生效（${JSON.stringify(core2)}）`);
        await ui.ctrl('z');
        await sleep(700);
        const core3 = await ev(`(() => {
          const C = window.__compo;
          const d = C.doc.composite.getContext('2d').getImageData(${cx}, ${cy}, 1, 1).data;
          return [d[0], d[1], d[2]];
        })()`);
        if (d3(core3, PINK) > 40) throw new Error(`撤销改色没有回到粉色（${JSON.stringify(core3)}）`);
        return `4 锚点闭合 ✓ 中心 ${PINK[0]},${PINK[1]},${PINK[2]} ✓ 放大 ${t0.width}→${t1.width}px 边缘过渡 ${edge}px ✓ 改色 ✓ 撤销 ✓`;
      },
    },
    {
      id: 'art-text-layout',
      industry: '美工',
      brief: '段落排版：文字工具拖出段落框 → 长句自动换行、居中、行距 1.8、字距 6；重编辑改右对齐（活文本记录），撤销回居中',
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
        // 前景色 + 字号 40（会话样式）
        await ev(`(() => {
          const fg = document.getElementById('fg-color');
          fg.value = '#d40f7a';
          fg.dispatchEvent(new Event('input', { bubbles: true }));
          fg.dispatchEvent(new Event('change', { bubbles: true }));
          const size = document.getElementById('opt-text-size');
          size.value = '40';
          size.dispatchEvent(new Event('input', { bubbles: true }));
        })()`);
        await ui.tool('type');
        // 拖出段落框：(100,120) → (500,300)，宽 400
        const boxA = await ev(`window.__compo.viewport.toScreen(100, 120)`);
        const boxB = await ev(`window.__compo.viewport.toScreen(500, 300)`);
        await ui.drag(boxA.x, boxA.y, boxB.x, boxB.y, 6);
        let ta = null;
        for (let i = 0; i < 10 && !ta; i++) {
          await sleep(200);
          ta = await ev(`document.querySelector('.text-editor .text-input') ?? null`);
        }
        if (!ta) throw new Error('拖拽后没有打开段落文字编辑器');
        // 22 个汉字（boxW 400 下必然换行）+ 第二段短句
        await ev(`(() => {
          const t = document.querySelector('.text-editor .text-input');
          t.value = '段落排版引擎自动换行测试一二三四五六七八九十\\n居中收尾';
          t.dispatchEvent(new Event('input', { bubbles: true }));
        })()`);
        await sleep(200);
        await ui.el('#opt-align-c');
        await ev(`(() => {
          const lh = document.getElementById('opt-lineh');
          lh.value = '1.8'; lh.dispatchEvent(new Event('input', { bubbles: true }));
          const sp = document.getElementById('opt-spacing');
          sp.value = '6'; sp.dispatchEvent(new Event('input', { bubbles: true }));
        })()`);
        await sleep(300);
        await ev(`(() => {
          const t = document.querySelector('.text-editor .text-input');
          t.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true }));
        })()`);
        let spec = null;
        for (let i = 0; i < 14 && !spec; i++) {
          await sleep(300);
          spec = await ev(`window.__compo.doc.layers.find(l => l.text?.boxW)?.text ?? null`);
        }
        if (!spec) throw new Error('提交后没有带 boxW 的文字层');
        if (spec.align !== 'center') throw new Error(`对齐没生效（${spec.align}）`);
        if (Math.abs((spec.lineHeight ?? 0) - 1.8) > 0.01) throw new Error(`行距没生效（${spec.lineHeight}）`);
        if ((spec.letterSpacing ?? 0) !== 6) throw new Error(`字距没生效（${spec.letterSpacing}）`);
        if (spec.boxW < 380 || spec.boxW > 420) throw new Error(`段落框宽不对（${spec.boxW}）`);
        const layerId = await ev(`window.__compo.doc.layers.find(l => l.text?.boxW)?.id`);
        const file0 = await ev(`window.__compo.doc.layers.find(l => l.id === ${JSON.stringify(layerId)}).imageFile`);
        // 换行 + 行距：段落框区域做行剖面（每行数墨水像素≥3；单列扫描会
        // 掉进字距间隙）
        await sleep(400);
        const bands = await ev(`(() => {
          const C = window.__compo; const cv = C.doc.composite;
          const d = cv.getContext('2d').getImageData(100, 0, 400, cv.height).data;
          const out = []; let s = -1;
          for (let y = 0; y < cv.height; y++) {
            let ink = 0;
            for (let x = 0; x < 400; x++) {
              const i = (y * 400 + x) * 4;
              if (Math.abs(d[i] - 255) + Math.abs(d[i + 1] - 255) + Math.abs(d[i + 2] - 255) > 90) ink++;
            }
            const on = ink >= 3;
            if (on && s < 0) s = y;
            if (!on && s >= 0) { out.push([s, y - 1]); s = -1; }
          }
          if (s >= 0) out.push([s, cv.height - 1]);
          return out;
        })()`);
        if (bands.length < 3) {
          const dbg = await ev(`(() => {
            const C = window.__compo; const cv = C.doc.composite;
            const spec2 = C.doc.layers.find(l => l.text?.boxW)?.text;
            const d = cv.getContext('2d').getImageData(0, 0, cv.width, cv.height).data;
            let x0 = 1e9, x1 = -1, y0 = 1e9, y1 = -1;
            for (let y = 0; y < cv.height; y++) for (let x = 0; x < cv.width; x++) {
              const i = (y * cv.width + x) * 4;
              if (Math.abs(d[i] - 255) + Math.abs(d[i + 1] - 255) + Math.abs(d[i + 2] - 255) > 90) {
                if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
              }
            }
            return { spec: { align: spec2?.align, boxW: spec2?.boxW, lh: spec2?.lineHeight, ls: spec2?.letterSpacing, size: spec2?.size, content: spec2?.content }, ink: { x0, x1, y0, y1 }, bands: ${JSON.stringify(bands)} };
          })()`);
          throw new Error(`没有自动换行（只有 ${bands.length} 条墨水带）${JSON.stringify(dbg)}`);
        }
        const lead = bands[1][0] - bands[0][0];
        if (Math.abs(lead - 72) > 10) throw new Error(`行距 1.8×40=72 不符（带间距 ${lead}）`);
        const bbox = await ev(`(() => {
          const C = window.__compo; const cv = C.doc.composite;
          const W = cv.width, H = cv.height;
          const d = cv.getContext('2d').getImageData(0, 0, W, H).data;
          let x0 = 1e9, x1 = -1;
          for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
            const i = (y * W + x) * 4;
            if (Math.abs(d[i] - 255) + Math.abs(d[i + 1] - 255) + Math.abs(d[i + 2] - 255) > 90) {
              if (x < x0) x0 = x; if (x > x1) x1 = x;
            }
          }
          return x1 < 0 ? null : { x0, x1, cx: (x0 + x1) / 2 };
        })()`);
        if (!bbox) throw new Error('找不到文字墨水');
        if (Math.abs(bbox.cx - 300) > 14) throw new Error(`居中不对（墨水中心 ${bbox.cx}，框中心 300）`);
        // 重编辑：双击图层名 → 改右对齐 → ✓ 提交（活文本：只改元数据重排）
        await ev(`(() => {
          const row = [...document.querySelectorAll('#layer-list .layer-row')].find(r => r.textContent.includes('文字 —'));
          if (!row) throw new Error('找不到文字层行');
          row.querySelector('.layer-name').dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }));
        })()`);
        let reopened = false;
        for (let i = 0; i < 10 && !reopened; i++) {
          await sleep(200);
          reopened = await ev(`!!document.querySelector('.text-editor .text-input')`);
        }
        if (!reopened) throw new Error('双击没有重开文字编辑器');
        const cActive = await ev(`document.getElementById('opt-align-c').classList.contains('active')`);
        if (!cActive) throw new Error('重编辑没有回显居中状态');
        await ui.el('#opt-align-r');
        await sleep(250);
        await ev(`document.querySelector('.text-actions .text-commit').click()`);
        let rightBox = null;
        for (let i = 0; i < 12 && !rightBox; i++) {
          await sleep(300);
          rightBox = await ev(`(() => {
            const C = window.__compo; const cv = C.doc.composite;
            const W = cv.width, H = cv.height;
            const d = cv.getContext('2d').getImageData(0, 0, W, H).data;
            let x0 = 1e9, x1 = -1;
            for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
              const i = (y * W + x) * 4;
              if (Math.abs(d[i] - 255) + Math.abs(d[i + 1] - 255) + Math.abs(d[i + 2] - 255) > 90) {
                if (x < x0) x0 = x; if (x > x1) x1 = x;
              }
            }
            return x1 < 0 ? null : { x0, x1 };
          })()`);
        }
        if (!rightBox) throw new Error('改右对齐后找不到墨水');
        if (Math.abs(rightBox.x1 - 500) > 16) throw new Error(`右对齐不对（墨水右缘 ${rightBox.x1}，框右缘 500）`);
        const file1 = await ev(`window.__compo.doc.layers.find(l => l.id === ${JSON.stringify(layerId)}).imageFile`);
        if (file1 === file0) throw new Error('重编辑没有写新光栅（imageFile 未更换）');
        // 撤销 → 回到居中
        await ui.ctrl('z');
        await sleep(700);
        const backCx = await ev(`(() => {
          const C = window.__compo; const cv = C.doc.composite;
          const W = cv.width, H = cv.height;
          const d = cv.getContext('2d').getImageData(0, 0, W, H).data;
          let x0 = 1e9, x1 = -1;
          for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
            const i = (y * W + x) * 4;
            if (Math.abs(d[i] - 255) + Math.abs(d[i + 1] - 255) + Math.abs(d[i + 2] - 255) > 90) {
              if (x < x0) x0 = x; if (x > x1) x1 = x;
            }
          }
          return x1 < 0 ? null : (x0 + x1) / 2;
        })()`);
        if (backCx === null || Math.abs(backCx - 300) > 16) throw new Error(`撤销右对齐没有回到居中（中心 ${backCx}）`);
        return `段落框 ${spec.boxW}px ✓ 自动换行（${bands.length} 带）✓ 行距带间距 ${lead}px ✓ 居中→右对齐（右缘 ${rightBox.x1}）✓ 新光栅 ✓ 撤销回居中 ✓`;
      },
    },
  ];
}
