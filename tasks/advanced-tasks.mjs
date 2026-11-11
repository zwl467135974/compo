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
          ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', ctrlKey: true, bubbles: true, cancelable: true }));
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
          row.querySelector('.layer-thumb').dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }));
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
          t.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', ctrlKey: true, bubbles: true, cancelable: true }));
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
          row.querySelector('.layer-thumb').dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }));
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
    {
      id: 'art-text-deep',
      industry: '美工',
      brief: '排版深水区：直排（竖排列右→左）+ 粗/斜体伪样式 + 路径文字（沿钢笔路径排字）',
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
        await ev(`(() => {
          const fg = document.getElementById('fg-color');
          fg.value = '#101820';
          fg.dispatchEvent(new Event('input', { bubbles: true }));
          fg.dispatchEvent(new Event('change', { bubbles: true }));
          const size = document.getElementById('opt-text-size');
          size.value = '40';
          size.dispatchEvent(new Event('input', { bubbles: true }));
        })()`);
        const inkCount = (x0, y0, x1, y1) => ev(`(() => {
          const C = window.__compo; const cv = C.doc.composite;
          const W = ${x1} - ${x0}, H = ${y1} - ${y0};
          const d = cv.getContext('2d').getImageData(${x0}, ${y0}, W, H).data;
          let n = 0;
          for (let i = 0; i < d.length; i += 4) {
            if (Math.abs(d[i] - 255) + Math.abs(d[i + 1] - 255) + Math.abs(d[i + 2] - 255) > 90) n++;
          }
          return n;
        })()`);
        const typeAt = async (docX, docY, content) => {
          const s = await ev(`window.__compo.viewport.toScreen(${docX}, ${docY})`);
          await ev(`window.__ui.cvDown(${s.x}, ${s.y}); window.__ui.cvUp(${s.x}, ${s.y});`);
          let ta = null;
          for (let i = 0; i < 10 && !ta; i++) {
            await sleep(180);
            ta = await ev(`document.querySelector('.text-editor .text-input') ?? null`);
          }
          if (!ta) throw new Error(`文字编辑器没有打开（${docX},${docY}）`);
          await ev(`(() => {
            const t = document.querySelector('.text-editor .text-input');
            t.value = ${JSON.stringify(content)};
            t.dispatchEvent(new Event('input', { bubbles: true }));
          })()`);
        };
        const commit = () => ev(`(() => {
          const t = document.querySelector('.text-editor .text-input');
          t.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', ctrlKey: true, bubbles: true, cancelable: true }));
        })()`);
        // —— 直排：20 字 → 520px 高内 13 字/列 → 2 列，列右→左 ——
        await ui.tool('type');
        await typeAt(600, 80, '一二三四五六七八九十甲乙丙丁戊己庚辛壬癸');
        await ui.el('#opt-vertical');
        await sleep(250);
        await commit();
        let vspec = null;
        for (let i = 0; i < 14 && !vspec; i++) {
          await sleep(300);
          vspec = await ev(`window.__compo.doc.layers.find(l => l.text?.direction === 'vertical')?.text ?? null`);
        }
        if (!vspec) throw new Error('直排文字层没有提交');
        await sleep(400);
        const bandsV = await ev(`(() => {
          const C = window.__compo; const cv = C.doc.composite;
          const d = cv.getContext('2d').getImageData(440, 60, 200, 520).data; // 钳在画布内（越界行是透明的，会被当墨水）
          const ink = (x, y) => { const i = (y * 200 + x) * 4; return Math.abs(d[i] - 255) + Math.abs(d[i + 1] - 255) + Math.abs(d[i + 2] - 255) > 90; };
          const colHas = [];
          for (let x = 0; x < 200; x++) {
            let n = 0;
            for (let y = 0; y < 520; y++) if (ink(x, y)) n++;
            colHas[x] = n >= 5;
          }
          const bands = [];
          for (let x = 0; x < 200; x++) {
            if (!colHas[x]) continue;
            const last = bands[bands.length - 1];
            if (last && x - last.x1 <= 6) { last.x1 = x; }
            else {
              let y0 = 1e9, y1 = -1;
              bands.push({ x0: x, x1: x, y0, y1, __probe: true });
            }
          }
          for (const b of bands) {
            for (let y = 0; y < 520; y++) for (let x = b.x0; x <= b.x1; x++) {
              if (ink(x, y)) { if (y < b.y0) b.y0 = y; if (y > b.y1) b.y1 = y; }
            }
            delete b.__probe;
          }
          return bands.map(b => ({ x0: 440 + b.x0, x1: 440 + b.x1, depth: b.y1 - b.y0 }));
        })()`);
        if (bandsV.length < 2) throw new Error(`直排没有分列（${JSON.stringify(bandsV)}）`);
        // 首列 13 字（深）在右，次列 7 字（浅）在左 —— 右列必须更深
        const right = bandsV.reduce((a, b) => (b.x0 > a.x0 ? b : a));
        const left = bandsV.reduce((a, b) => (b.x0 < a.x0 ? b : a));
        if (right.depth <= left.depth) throw new Error(`列序不对：右列应更深（右 ${right.depth} vs 左 ${left.depth}）`);
        // —— 粗斜体：同字同位对比，粗体墨量必须明显更多 ——
        await ui.el('#opt-vertical'); // 再点一次关掉直排
        await ev(`(() => {
          const size = document.getElementById('opt-text-size');
          size.value = '48';
          size.dispatchEvent(new Event('input', { bubbles: true }));
        })()`);
        await typeAt(80, 420, 'W');
        await commit();
        await sleep(500);
        const plainInk = await inkCount(70, 410, 180, 490);
        await typeAt(80, 490, 'W');
        await ui.el('#opt-bold');
        await ui.el('#opt-italic');
        await sleep(250);
        await commit();
        let bspec = null;
        for (let i = 0; i < 12 && !bspec; i++) {
          await sleep(300);
          bspec = await ev(`window.__compo.doc.layers.filter(l => l.text?.bold).pop()?.text ?? null`);
        }
        if (!bspec || bspec.italic !== true) throw new Error('粗/斜体没有写入规格');
        await sleep(400);
        const boldInk = await inkCount(70, 480, 180, 560);
        if (boldInk < plainInk * 1.08) throw new Error(`粗体墨量没有增加（${plainInk} → ${boldInk}）`);
        // —— 路径文字：钢笔画三角路径 → 激活该层 → 文字工具点路径 ——
        await ui.tool('pen');
        const tri = await ev(`(() => {
          const C = window.__compo;
          return [[200, 380], [400, 480], [620, 380]].map(([x, y]) => C.viewport.toScreen(x, y));
        })()`);
        for (const p of tri) {
          await ev(`window.__ui.cvDown(${p.x}, ${p.y}); window.__ui.cvUp(${p.x}, ${p.y});`);
          await sleep(130);
        }
        await ev(`window.__ui.cvDown(${tri[0].x}, ${tri[0].y}); window.__ui.cvUp(${tri[0].x}, ${tri[0].y});`);
        let pathLayerId = null;
        for (let i = 0; i < 12 && !pathLayerId; i++) {
          await sleep(300);
          pathLayerId = await ev(`window.__compo.doc.layers.find(l => l.shape?.kind === 'path')?.id ?? null`);
        }
        if (!pathLayerId) throw new Error('钢笔路径层没有出现');
        await sleep(600);
        await ui.tool('type');
        await ev(`(() => {
          const size = document.getElementById('opt-text-size');
          size.value = '36';
          size.dispatchEvent(new Event('input', { bubbles: true }));
        })()`);
        // 点在第一段中点附近（距折线 ≤12px 命中）
        const mid = await ev(`window.__compo.viewport.toScreen(300, 430)`);
        await ev(`window.__ui.cvDown(${mid.x}, ${mid.y}); window.__ui.cvUp(${mid.x}, ${mid.y});`);
        let pta = null;
        for (let i = 0; i < 10 && !pta; i++) {
          await sleep(180);
          pta = await ev(`document.querySelector('.text-editor .text-input') ?? null`);
        }
        if (!pta) throw new Error('点在路径上没有打开路径文字会话');
        await ev(`(() => {
          const t = document.querySelector('.text-editor .text-input');
          t.value = '路径文字测试';
          t.dispatchEvent(new Event('input', { bubbles: true }));
        })()`);
        await commit();
        let tspec = null;
        for (let i = 0; i < 14 && !tspec; i++) {
          await sleep(300);
          tspec = await ev(`window.__compo.doc.layers.find(l => l.text?.path)?.text ?? null`);
        }
        if (!tspec) throw new Error('路径文字层没有提交');
        if (!tspec.path || tspec.path.length < 3) throw new Error('路径元数据缺失');
        await sleep(500);
        // 隐藏三角形形状层，隔离文字墨水
        await ev(`(() => {
          const C = window.__compo;
          const l = C.doc.layers.find(x => x.id === ${JSON.stringify(pathLayerId)});
          if (l) l.visible = false;
          C.doc.notify();
        })()`);
        await sleep(700);
        const nearInk = await inkCount(240, 390, 360, 470);   // 第一段中段
        const farInk = await inkCount(60, 60, 160, 160);      // 远离路径的角落
        if (nearInk < 40) throw new Error(`路径文字没有落在路径附近（墨点 ${nearInk}）`);
        if (farInk > 0) throw new Error('远离路径处出现墨水');
        const cols = (await ui.state()).layers.length;
        return `直排 ${bandsV.length} 列（右列深 ${right.depth} > 左列 ${left.depth}）✓ 粗体墨量 ${plainInk}→${boldInk} ✓ 斜体 ✓ 路径文字（${tspec.path.length} 点，沿段墨点 ${nearInk}）✓ 共 ${cols} 层`;
      },
    },
    {
      id: 'design-anchor-edit',
      industry: '设计',
      brief: '锚点级编辑：钢笔拖手柄画贝塞尔 blob → 拖动锚点重排 → Alt 删锚点（可撤销）→ 曲线上插锚点',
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
        await ev(`(() => {
          const fg = document.getElementById('fg-color');
          fg.value = '#7b2ff7';
          fg.dispatchEvent(new Event('input', { bubbles: true }));
          fg.dispatchEvent(new Event('change', { bubbles: true }));
        })()`);
        await ui.tool('pen');
        // —— 曲线绘制：点击落锚 + 拖拽拉手柄（外凸 blob）——
        const drags = [
          [[400, 150], [455, 150]],
          [[620, 320], [620, 375]],
          [[400, 500], [345, 500]],
          [[180, 320], [180, 265]],
        ];
        for (const [[ax, ay], [hx, hy]] of drags) {
          const a = await ev(`window.__compo.viewport.toScreen(${ax}, ${ay})`);
          const h = await ev(`window.__compo.viewport.toScreen(${hx}, ${hy})`);
          await ui.drag(a.x, a.y, h.x, h.y, 5);
          await sleep(160);
        }
        const first = await ev(`window.__compo.viewport.toScreen(400, 150)`);
        await ev(`window.__ui.cvDown(${first.x}, ${first.y}); window.__ui.cvUp(${first.x}, ${first.y});`);
        let layer = null;
        for (let i = 0; i < 14 && !layer; i++) {
          await sleep(300);
          layer = await ev(`(() => {
            const C = window.__compo;
            const l = C.doc.layers.find(x => x.shape?.kind === 'path');
            return l ? { id: l.id, pts: l.shape.points, file: l.imageFile, t: l.transform } : null;
          })()`);
        }
        if (!layer) throw new Error('钢笔 blob 没有提交');
        if (layer.pts.length !== 4) throw new Error(`锚点数 ${layer.pts.length}`);
        const curved = layer.pts.filter((p) => p.h1 && p.h2).length;
        if (curved < 3) throw new Error(`手柄拖拽没有生效（带手柄锚点 ${curved}/4）`);
        const d3 = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
        await sleep(400);
        const core0 = await ev(`(() => {
          const C = window.__compo;
          const d = C.doc.composite.getContext('2d').getImageData(400, 320, 1, 1).data;
          return [d[0], d[1], d[2]];
        })()`);
        if (d3(core0, [123, 47, 247]) > 50) throw new Error(`blob 中心没有填充（${JSON.stringify(core0)}）`);
        // —— 拖动锚点：上锚 → 上移；提交即不可变重排 ——
        const a0doc = { x: layer.t.x + layer.pts[0].x, y: layer.t.y + layer.pts[0].y };
        const fromS = await ev(`window.__compo.viewport.toScreen(${a0doc.x}, ${a0doc.y})`);
        const toS = await ev(`window.__compo.viewport.toScreen(${a0doc.x + 30}, ${a0doc.y - 70})`);
        await ui.drag(fromS.x, fromS.y, toS.x, toS.y, 5);
        await sleep(1200);
        const moved = await ev(`(() => {
          const C = window.__compo;
          const l = C.doc.layers.find(x => x.id === ${JSON.stringify(layer.id)});
          return { y: l.shape.points[0].y, x: l.shape.points[0].x, ty: l.transform.y, file: l.imageFile, h2: l.shape.points[0].h2 };
        })()`);
        // 每次锚点编辑都会重定基到新墨水包围盒 —— 只能比文档空间坐标
        const oldY = layer.t.y + layer.pts[0].y;
        const movedY = moved.ty + moved.y;
        if (!(movedY < oldY - 55)) throw new Error(`锚点拖动没有生效（doc y ${oldY}→${movedY}）`);
        if (!moved.h2) throw new Error('拖动锚点丢了手柄');
        if (moved.file === layer.file) throw new Error('锚点编辑没有写新光栅');
        const core1 = await ev(`(() => {
          const C = window.__compo;
          const d = C.doc.composite.getContext('2d').getImageData(400, 330, 1, 1).data;
          return [d[0], d[1], d[2]];
        })()`);
        if (d3(core1, [123, 47, 247]) > 60) throw new Error(`重排后中心颜色不对（${JSON.stringify(core1)}）`);
        // —— Alt+点击删锚点 4→3，Ctrl+Z 回 4 ——
        const delS = await ev(`(() => {
          const C = window.__compo;
          const l = C.doc.layers.find(x => x.id === ${JSON.stringify(layer.id)});
          return C.viewport.toScreen(l.transform.x + l.shape.points[0].x, l.transform.y + l.shape.points[0].y);
        })()`);
        await ev(`window.__ui.cvDown(${delS.x}, ${delS.y}, { altKey: true }); window.__ui.cvUp(${delS.x}, ${delS.y}, { altKey: true });`);
        await sleep(1200);
        const nAfterDel = await ev(`window.__compo.doc.layers.find(x => x.id === ${JSON.stringify(layer.id)}).shape.points.length`);
        if (nAfterDel !== 3) throw new Error(`Alt 删锚点没有生效（${nAfterDel}）`);
        await ui.ctrl('z');
        await sleep(800);
        const nAfterUndo = await ev(`window.__compo.doc.layers.find(x => x.id === ${JSON.stringify(layer.id)}).shape.points.length`);
        if (nAfterUndo !== 4) throw new Error(`撤销删锚点没有回来（${nAfterUndo}）`);
        // —— 曲线上插锚点：第一段 t=0.5 处（页内算三次曲线点）——
        const insertPt = await ev(`(() => {
          const C = window.__compo;
          const l = C.doc.layers.find(x => x.id === ${JSON.stringify(layer.id)});
          const t = l.transform;
          const A = l.shape.points.map(p => ({
            x: t.x + p.x, y: t.y + p.y,
            h1: p.h1 ? { x: t.x + p.h1.x, y: t.y + p.h1.y } : undefined,
            h2: p.h2 ? { x: t.x + p.h2.x, y: t.y + p.h2.y } : undefined,
          }));
          const a = A[0], b = A[1];
          const c1 = a.h2 ?? a, c2 = b.h1 ?? b;
          const bez = (p0, p1, p2, p3) => 0.125 * p0 + 0.375 * p1 + 0.375 * p2 + 0.125 * p3;
          return C.viewport.toScreen(bez(a.x, c1.x, c2.x, b.x), bez(a.y, c1.y, c2.y, b.y));
        })()`);
        await ev(`window.__ui.cvDown(${insertPt.x}, ${insertPt.y}); window.__ui.cvUp(${insertPt.x}, ${insertPt.y});`);
        await sleep(1200);
        const nAfterIns = await ev(`window.__compo.doc.layers.find(x => x.id === ${JSON.stringify(layer.id)}).shape.points.length`);
        if (nAfterIns !== 5) throw new Error(`曲线上插锚点没有生效（${nAfterIns}）`);
        const smooth = await ev(`(() => {
          const C = window.__compo;
          const l = C.doc.layers.find(x => x.id === ${JSON.stringify(layer.id)});
          return l.shape.points.some(p => p.h1 && p.h2 && p.x !== p.h1.x);
        })()`);
        if (!smooth) throw new Error('插入的锚点没有手柄（曲线被拍平了）');
        return `贝塞尔 4 锚点（${curved} 带手柄）✓ 中心填充 ✓ 拖锚重排（doc y ${Math.round(oldY)}→${Math.round(movedY)}，新光栅）✓ Alt 删（4→3）✓ 撤销（→4）✓ 曲线插点（→5，保手柄）✓`;
      },
    },
    {
      id: 'design-align-distribute',
      industry: '设计',
      brief: '对齐与分布：三个错位矩形多选 → 左对齐（边线严格齐）→ 水平等间距分布（间隙相等）→ 撤销还原（移植自 Compositor LayerAlign）',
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
        const rects = [
          [[100, 100], [160, 160]],
          [[300, 200], [340, 240]],
          [[500, 120], [590, 280]],
        ];
        await ui.tool('shape-rect');
        for (const [[ax, ay], [bx, by]] of rects) {
          const a = await ev(`window.__compo.viewport.toScreen(${ax}, ${ay})`);
          const b = await ev(`window.__compo.viewport.toScreen(${bx}, ${by})`);
          await ui.drag(a.x, a.y, b.x, b.y, 5);
          await sleep(450);
        }
        const shapes = await ev(`window.__compo.doc.layers.filter(l => l.shape?.kind === 'rect').map(l => ({ id: l.id, t: l.transform }))`);
        if (shapes.length !== 3) throw new Error(`矩形层不足（${shapes.length}）`);
        if (process.env.ALIGN_DBG) console.log('created:', JSON.stringify(shapes.map(x => x.t)));
        // 面板 Ctrl+点 toggle；首个 Ctrl 点击会把激活层一并带入集合
        // （第三层正是激活层），所以只需 Ctrl 点前两层
        for (const sh of shapes.slice(0, 2)) {
          await ev(`(() => {
            const row = document.querySelector('#layer-list .layer-row[data-id="' + ${JSON.stringify(sh.id)} + '"]');
            row.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ctrlKey: true }));
          })()`);
          await sleep(120);
        }
        const nsel = await ev(`window.__compo.doc.selectionIds().length`);
        if (nsel !== 3) throw new Error(`多选失败（${nsel}/3）`);
        await ui.tool('move');
        await sleep(300);
        // 先分布（错位布局 → 正间隙），再对齐（分布后全部同 x 会让等间距
        // 退化成均匀重叠——那是对的正确行为，不是好测试场景）
        await ui.el('#btn-align-layers');
        await sleep(250);
        await ev(`(() => {
          const cells = [...document.querySelectorAll('.align-cell')];
          cells.find(c => c.title === '水平分布（等间距）')?.click();
        })()`);
        await sleep(700);
        const boxes = await ev(`window.__compo.doc.layers.filter(l => l.shape?.kind === 'rect').map(l => ({ x: l.transform.x, w: l.transform.width })).sort((a, b) => a.x - b.x)`);
        const gaps = [boxes[1].x - (boxes[0].x + boxes[0].w), boxes[2].x - (boxes[1].x + boxes[1].w)];
        if (gaps[0] < 5 || Math.abs(gaps[0] - gaps[1]) > 1.5) throw new Error(`等间距分布失败（间隙 ${gaps[0]} vs ${gaps[1]}，boxes=${JSON.stringify(boxes)}）`);
        await ui.el('#btn-align-layers');
        await sleep(250);
        await ev(`(() => {
          const cells = [...document.querySelectorAll('.align-cell')];
          const b = cells.find(c => c.title === '左对齐');
          if (!b) throw new Error('对齐面板没有左对齐');
          b.click();
        })()`);
        await sleep(700);
        const afterLeft = await ev(`window.__compo.doc.layers.filter(l => l.shape?.kind === 'rect').map(l => l.transform.x)`);
        if (new Set(afterLeft).size !== 1) throw new Error(`左对齐后 x 不齐（${JSON.stringify(afterLeft)}）`);
        await ui.ctrl('z');
        await ui.ctrl('z');
        await sleep(600);
        const restored = await ev(`window.__compo.doc.layers.filter(l => l.shape?.kind === 'rect').map(l => l.transform.x)`);
        const orig = shapes.map((sh) => sh.t.x);
        if (JSON.stringify([...restored].sort((a, b) => a - b)) !== JSON.stringify([...orig].sort((a, b) => a - b))) {
          throw new Error(`撤销没有还原（${JSON.stringify(restored)} vs ${JSON.stringify(orig)}）`);
        }
        return `多选 3 层 ✓ 等间距（间隙 ${gaps[0].toFixed(1)}/${gaps[1].toFixed(1)}）✓ 左对齐（x 全等 ${afterLeft[0]}）✓ 撤销还原 ✓`;
      },
    },
    {
      id: 'art-line-crop',
      industry: '美工',
      brief: '线型与裁剪比例：8px 圆头虚线（光栅断续可测）+ 1:1 裁剪（结果必为方形画布）',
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
        await ev(`(() => {
          const fg = document.getElementById('fg-color');
          fg.value = '#d81b60';
          fg.dispatchEvent(new Event('input', { bubbles: true }));
          fg.dispatchEvent(new Event('change', { bubbles: true }));
        })()`);
        await ui.tool('shape-line');
        await sleep(250);
        await ev(`(() => {
          const w = document.getElementById('opt-line-w');
          w.value = '8'; w.dispatchEvent(new Event('input', { bubbles: true }));
          const st = document.getElementById('opt-line-style');
          st.value = 'dashed'; st.dispatchEvent(new Event('change', { bubbles: true }));
          const cap = document.getElementById('opt-line-cap');
          cap.value = 'round'; cap.dispatchEvent(new Event('change', { bubbles: true }));
        })()`);
        const a = await ev(`window.__compo.viewport.toScreen(100, 100)`);
        const b = await ev(`window.__compo.viewport.toScreen(700, 100)`);
        await ui.drag(a.x, a.y, b.x, b.y, 6);
        let lineLayer = null;
        for (let i = 0; i < 12 && !lineLayer; i++) {
          await sleep(300);
          lineLayer = await ev(`window.__compo.doc.layers.find(l => l.shape?.kind === 'line') ?? null`);
        }
        if (!lineLayer) throw new Error('直线层没有创建');
        if (lineLayer.shape.lineWidth !== 8 || lineLayer.shape.lineStyle !== 'dashed' || lineLayer.shape.lineCap !== 'round') {
          throw new Error(`线参数没进规格（${JSON.stringify(lineLayer.shape)}）`);
        }
        await sleep(400);
        const profile = await ev(`(() => {
          const C = window.__compo; const cv = C.doc.composite;
          // 扫 95..105 一段行，取墨最多的那行（拖拽取整让线心落在哪行不定）
          let best = { ink: 0, first: -1, last: -1 };
          for (let y = 95; y <= 105; y++) {
            const d = cv.getContext('2d').getImageData(90, y, 620, 1).data;
            const on = [];
            for (let x = 0; x < 620; x++) {
              if (Math.abs(d[x * 4] - 255) + Math.abs(d[x * 4 + 1] - 255) + Math.abs(d[x * 4 + 2] - 255) > 90) on.push(x);
            }
            if (on.length > best.ink) best = { ink: on.length, first: on[0], last: on[on.length - 1] };
          }
          return best;
        })()`);
        if (profile.ink < 150 || profile.ink > 450) throw new Error(`虚线断续不对（墨点 ${profile.ink}/620）`);
        if (profile.first === -1 || profile.first > 18) throw new Error(`圆头没越过起点（首墨 x=${profile.first + 90}）`);
        await ui.tool('crop');
        await sleep(250);
        await ev(`(() => {
          const sel = document.getElementById('opt-crop-ratio');
          sel.value = '1'; sel.dispatchEvent(new Event('change', { bubbles: true }));
        })()`);
        const ca = await ev(`window.__compo.viewport.toScreen(100, 80)`);
        const cb = await ev(`window.__compo.viewport.toScreen(600, 500)`);
        await ui.drag(ca.x, ca.y, cb.x, cb.y, 6);
        await sleep(300);
        await ui.key('Enter');
        await sleep(900);
        const canvas1 = await ev(`window.__compo.doc.manifest.canvas`);
        if (canvas1.width !== canvas1.height) throw new Error(`1:1 裁剪后不是方形（${canvas1.width}x${canvas1.height}）`);
        const side = Math.min(canvas1.width, canvas1.height);
        if (side < 300 || side > 500) throw new Error(`1:1 尺寸可疑（${side}px）`);
        await ui.ctrl('z');
        await sleep(600);
        const canvas2 = await ev(`window.__compo.doc.manifest.canvas`);
        if (canvas2.width !== 800) throw new Error(`撤销裁剪没有还原画布（${canvas2.width}）`);
        return `8px 圆头虚线（墨点 ${profile.ink}/620，圆头越过起点）✓ 1:1 裁剪（${canvas1.width}×${canvas1.height}）✓ 撤销还原 ✓`;
      },
    },
    {
      id: 'retouch-rgb-split',
      industry: '修图',
      brief: 'RGB 色散（移植 Compositor 1.5.5）：黑白硬边 → 光谱扇出成 fringe；径向模式中心保持锐利',
      file: null,
      async run() {
        await waitFor(`!document.getElementById('start-overlay').hidden`, 8000, 'welcome');
        await ui.el('#wc-new');
        await sleep(400);
        await ev(`(() => {
          const wrap = window.__ui.openWrap();
          if (!wrap) throw new Error('新建文档对话框没有出现');
          wrap.querySelector('#nd-w').value = '400';
          wrap.querySelector('#nd-h').value = '300';
          wrap.querySelector('#nd-bg').value = 'white';
          wrap.querySelector('[data-act="ok"]').click();
        })()`);
        await waitFor(`window.__compo.doc.manifest && window.__compo.doc.manifest.canvas.width === 400`, 15000, '新文档就绪');
        await sleep(600);
        await ev(`(() => {
          const fg = document.getElementById('fg-color');
          fg.value = '#000000';
          fg.dispatchEvent(new Event('input', { bubbles: true }));
          fg.dispatchEvent(new Event('change', { bubbles: true }));
        })()`);
        await ui.tool('shape-rect');
        const a = await ev(`window.__compo.viewport.toScreen(0, 0)`);
        const b = await ev(`window.__compo.viewport.toScreen(200, 300)`);
        await ui.drag(a.x, a.y, b.x, b.y, 6);
        await sleep(700);
        await ev(`(() => {
          const sel = document.getElementById('btn-add-adjustment');
          sel.value = 'rgb-split';
          sel.dispatchEvent(new Event('change', { bubbles: true }));
        })()`);
        await sleep(500);
        const wrapOk = await ev(`(() => {
          const w = window.__ui.openWrap();
          return w && w.textContent.includes('色散距离') ? true : false;
        })()`);
        if (!wrapOk) throw new Error('RGB 色散对话框没有打开');
        await ev(`(() => {
          const w = window.__ui.openWrap();
          const rows = [...w.querySelectorAll('.dlg-row')];
          const row = rows.find(r => r.textContent.includes('色散距离'));
          const input = row.querySelector('input[type="range"]');
          input.value = '24';
          input.dispatchEvent(new Event('input', { bubbles: true }));
        })()`);
        await sleep(600);
        await ui.dialogButton('ok');
        await sleep(900);
        const probe = await ev(`(() => {
          const C = window.__compo; const cv = C.doc.composite;
          const px = (x, y) => { const d = cv.getContext('2d').getImageData(x, y, 1, 1).data; return [d[0], d[1], d[2]]; };
          return { darkFar: px(10, 150), darkFringe: px(190, 150), liteFringe: px(210, 150), liteFar: px(390, 150) };
        })()`);
        const d3 = (p) => p[2] - p[0];
        if (d3(probe.darkFar) !== 0 || probe.darkFar[0] !== 0) throw new Error(`远黑被误伤（${JSON.stringify(probe.darkFar)}）`);
        if (probe.liteFar[0] !== 255) throw new Error(`远白被误伤（${JSON.stringify(probe.liteFar)}）`);
        if (d3(probe.darkFringe) < 25) throw new Error(`暗侧没有蓝色 fringe（${JSON.stringify(probe.darkFringe)}）`);
        if (d3(probe.liteFringe) < 15) throw new Error(`亮侧没有光谱 fringe（${JSON.stringify(probe.liteFringe)}）`);
        await ev(`(() => {
          const C = window.__compo;
          const adj = C.doc.layers.find(l => l.adjustment?.type === 'rgb-split');
          adj.adjustment.radial = true;
          C.doc.recompose();
        })()`);
        await sleep(900);
        const center = await ev(`(() => {
          const C = window.__compo; const cv = C.doc.composite;
          const d = cv.getContext('2d').getImageData(200, 150, 1, 1).data;
          return [d[0], d[1], d[2]];
        })()`);
        if (Math.abs(center[2] - center[0]) > 80) throw new Error(`径向中心应保持锐利（${JSON.stringify(center)}）`);
        return `硬边光谱扇出 ✓（暗侧 ${JSON.stringify(probe.darkFringe)}，亮侧 ${JSON.stringify(probe.liteFringe)}）远端无损 ✓ 径向中心锐利（${JSON.stringify(center)}）✓`;
      },
    },
    {
      id: 'game-channel-pack',
      industry: '游戏美术',
      brief: 'Channel Pack 导出（移植 Compositor 1.5.5）：r/g/b/a 四层灰度按名自动预选 → 打包进一张 PNG 的 RGBA',
      file: null,
      async run() {
        await waitFor(`!document.getElementById('start-overlay').hidden`, 8000, 'welcome');
        await ui.el('#wc-new');
        await sleep(400);
        await ev(`(() => {
          const wrap = window.__ui.openWrap();
          if (!wrap) throw new Error('新建文档对话框没有出现');
          wrap.querySelector('#nd-w').value = '200';
          wrap.querySelector('#nd-h').value = '150';
          wrap.querySelector('#nd-bg').value = 'white';
          wrap.querySelector('[data-act="ok"]').click();
        })()`);
        await waitFor(`window.__compo.doc.manifest && window.__compo.doc.manifest.canvas.width === 200`, 15000, '新文档就绪');
        await sleep(600);
        const grays = [['r', '#c8c8c8'], ['g', '#969696'], ['b', '#646464'], ['a', '#dcdcdc']];
        await ui.tool('shape-rect');
        for (const [name, hex] of grays) {
          await ev(`(() => {
            const fg = document.getElementById('fg-color');
            fg.value = ${JSON.stringify(hex)};
            fg.dispatchEvent(new Event('input', { bubbles: true }));
            fg.dispatchEvent(new Event('change', { bubbles: true }));
          })()`);
          const a = await ev(`window.__compo.viewport.toScreen(0, 0)`);
          const b = await ev(`window.__compo.viewport.toScreen(200, 150)`);
          await ui.drag(a.x, a.y, b.x, b.y, 6);
          await sleep(500);
          const lastShape = await ev(`window.__compo.doc.layers.filter(l => l.shape?.kind === 'rect').pop().id`);
          await ev(`(() => {
            // 形状层双击开的是形状编辑器——重命名走右键菜单
            const row = document.querySelector('#layer-list .layer-row[data-id="' + ${JSON.stringify(lastShape)} + '"]');
            row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 300, clientY: 300 }));
          })()`);
          await sleep(300);
          // 点击、输入、提交同一 evaluate 内完成——输入框存活窗口里的任何
          // 重渲染都会把它自动提交掉（by design），跨 evaluate 必输竞态
          await ev(`(() => {
            const item = [...document.querySelectorAll('button')].find(b => b.textContent.trim() === '重命名');
            if (!item) throw new Error('右键菜单没有重命名');
            item.click();
            const input = document.querySelector('#layer-list input');
            if (!input) throw new Error('重命名输入框没出现');
            input.value = ${JSON.stringify(name)};
            input.dispatchEvent(new Event('input', { bubbles: true }));
            input.dispatchEvent(new FocusEvent('blur'));
          })()`);
          await sleep(250);
        }
        const names = await ev(`window.__compo.doc.layers.filter(l => l.shape?.kind === 'rect').map(l => l.name)`);
        for (const [n] of grays) {
          if (!names.includes(n)) throw new Error(`层 ${n} 没建好（${JSON.stringify(names)}）`);
        }
        await ev(`(() => {
          window.__capturedExport = null;
          window.__origClick = HTMLAnchorElement.prototype.click;
          HTMLAnchorElement.prototype.click = function () {
            window.__capturedExport = { name: this.download, href: this.href };
          };
        })()`);
        await ui.el('#btn-export');
        await sleep(300);
        await ev(`(() => {
          const sel = document.getElementById('exp-format');
          sel.value = 'channel-pack';
          sel.dispatchEvent(new Event('change', { bubbles: true }));
        })()`);
        await sleep(400);
        const prePick = await ev(`(() => {
          const row = document.getElementById('exp-pack-row');
          if (!row || row.style.display === 'none') return null;
          const sels = [...row.querySelectorAll('select')];
          return sels.map(s => {
            const C = window.__compo;
            const l = C.doc.layers.find(x => x.id === s.value);
            return l ? (l.name ?? '') : s.value;
          });
        })()`);
        if (!prePick) throw new Error('Channel Pack 选择行没有出现');
        if (JSON.stringify(prePick) !== JSON.stringify(['r', 'g', 'b', 'a'])) {
          throw new Error(`按名自动预选不对（${JSON.stringify(prePick)}）`);
        }
        await ui.dialogButton('ok');
        await sleep(1500);
        await ev(`() => { HTMLAnchorElement.prototype.click = window.__origClick; }`);
        const cap = await ev(`window.__capturedExport`);
        if (!cap || !cap.name.endsWith('-pack.png')) throw new Error(`导出没有触发（${JSON.stringify(cap?.name ?? null)}）`);
        // Node 端解 PNG：四通道必须等于四层灰度
        const { inflateSync } = await import('node:zlib');
        const bin = Buffer.from(cap.href.slice(cap.href.indexOf(',') + 1), 'base64');
        const dv = (o) => ((bin[o] << 24) | (bin[o + 1] << 16) | (bin[o + 2] << 8) | bin[o + 3]) >>> 0;
        if (dv(16) !== 200 || dv(20) !== 150) throw new Error(`尺寸不对（${dv(16)}x${dv(20)}）`);
        if (bin[24] !== 8 || bin[25] !== 6) throw new Error('不是 8-bit RGBA');
        const idats = [];
        let p = 8;
        while (p < bin.length) {
          const len = dv(p);
          const type = String.fromCharCode(bin[p + 4], bin[p + 5], bin[p + 6], bin[p + 7]);
          if (type === 'IDAT') idats.push(bin.subarray(p + 8, p + 8 + len));
          p += 12 + len;
        }
        const raw = inflateSync(Buffer.concat(idats));
        const stride = 200 * 4 + 1;
        const mid = [raw[75 * stride + 1 + 100 * 4], raw[75 * stride + 2 + 100 * 4], raw[75 * stride + 3 + 100 * 4], raw[75 * stride + 4 + 100 * 4]];
        const want = [200, 150, 100, 220];
        for (let c = 0; c < 4; c++) {
          if (Math.abs(mid[c] - want[c]) > 2) throw new Error(`通道 ${c} 不对（RGBA=${JSON.stringify(mid)}，期望 ${JSON.stringify(want)}）`);
        }
        return `四通道打包 ✓（RGBA=${JSON.stringify(mid)}）按名预选 r/g/b/a ✓ 手写 PNG（alpha 独立于颜色）✓`;
      },
    },
    {
      id: 'design-pdf-import',
      industry: '设计',
      brief: 'PDF 导入（移植 Compositor 1.5.4）：两页 PDF → 每页一层（300dpi 光栅、按画布适配）；顶层墨水即页面内容',
      file: null,
      async run() {
        const { spawnSync } = await import('node:child_process');
        const { existsSync } = await import('node:fs');
        const fx = 'tmp/ui-materials/pdf-two-pages.pdf';
        const gen = spawnSync('npx', ['tsx', 'scripts/make-pdf-fixture.ts', fx], { cwd: process.cwd(), encoding: 'utf8', timeout: 120000, shell: true });
        if (gen.status !== 0 || !existsSync(fx)) throw new Error(`夹具生成失败：${(gen.stderr ?? '').slice(0, 160)}`);
        // 有工程时导入：每页一层、适配画布（devfile 经真实导入按钮）
        await nav(`${PAGE}?project=demo/sunset.compo&devfile=${encodeURIComponent(fx)}`);
        const n0 = (await ui.state()).layers.length;
        await ui.el('#btn-import');
        await waitFor(`window.__compo.doc.layers.some(l => (l.name ?? '').includes('页 2'))`, 90000, '两页都导入'); // 90s：vite 首次冷编译 pdfjs 依赖预打包可能 >30s
        await sleep(2500);
        const rep = await ev(`!!window.__ui.openWrap()`);
        if (rep) await ui.dialogButton('ok');
        await sleep(800);
        const layers = await ev(`window.__compo.doc.layers.map(l => ({ n: l.name ?? '', t: l.transform }))`);
        const p1 = layers.find((l) => l.n.includes('页 1'));
        const p2 = layers.find((l) => l.n.includes('页 2'));
        if (!p1 || !p2) throw new Error(`页层缺失（${JSON.stringify(layers.map((l) => l.n))}）`);
        if (layers.length !== n0 + 2) throw new Error(`层数不对（${n0}→${layers.length}）`);
        // 300dpi 光栅（300×200pt → 1250×833px）适配进画布：宽=画布宽、
        // 高保持页面纵横比 1.5
        const cvs = await ev(`window.__compo.doc.manifest.canvas`);
        if (!p2.t || Math.abs(p2.t.width - cvs.width) > 2) throw new Error(`页面没有适配画布宽（${JSON.stringify(p2.t)}，画布 ${cvs.width}）`);
        if (Math.abs(p2.t.width / p2.t.height - 1.5) > 0.05) throw new Error(`页面纵横比不对（${p2.t.width}/${p2.t.height}）`);
        await ev(`(() => {
          const rows = [...document.querySelectorAll('#layer-list .layer-row')].filter(r => r.textContent.includes('页 2'));
          rows[0]?.click();
        })()`);
        await sleep(400);
        const cx = Math.round(p2.t.x + p2.t.width / 2);
        const cy = Math.round(p2.t.y + p2.t.height / 2);
        const ink = await ev(`(() => {
          const C = window.__compo;
          const d = C.doc.composite.getContext('2d').getImageData(${cx}, ${cy}, 1, 1).data;
          return [d[0], d[1], d[2]];
        })()`);
        const d3 = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
        if (d3(ink, [30, 60, 220]) > 60) throw new Error(`页 2 墨水不是蓝色（${JSON.stringify(ink)}）`);
        return `每页一层 ✓（${n0}→${layers.length}）300dpi 适配（${Math.round(p2.t.width)}px）✓ 顶层蓝页墨水 ✓`;
      },
    },
    {
      id: 'design-gif-timeline',
      industry: '动效',
      brief: 'GIF 图层（v7，lean 移植 Compositor 1.5.6）：导入 4 帧动画 → 时间轴出现 → 点帧走画布 → 重定时 → 复制/删帧 → 播放 → 导出 GIF（闭环）',
      file: null,
      async run() {
        // 冷启动：devfile 喂真导入路径，nav() 自己会点欢迎页的「打开图片」，
        // 文档按首帧 120×90 建尺寸（GIF 1:1 落位）
        await nav(`${PAGE}?devfile=${encodeURIComponent('demo/bounce.gif')}`);
        await waitFor(`window.__compo.doc.layers.some(l => l.animation?.frames.length === 4)`, 30000, 'GIF 导入为动画图层');
        await sleep(900);
        const doc0 = await ev(`(() => {
          const C = window.__compo;
          const l = C.doc.layers.find(x => x.animation);
          return { canvas: C.doc.manifest.canvas, version: C.doc.manifest.version,
                   frames: l.animation.frames.map(f => f.delayMs), loop: l.animation.loopCount,
                   thumbs: document.querySelectorAll('#tl-frames .tl-frame').length,
                   timelineShown: !document.getElementById('timeline').hidden,
                   loopText: document.getElementById('tl-loop').textContent };
        })()`);
        if (doc0.canvas.width !== 120 || doc0.canvas.height !== 90) throw new Error(`画布没按 GIF 建尺寸（${doc0.canvas.width}×${doc0.canvas.height}）`);
        if (doc0.version !== 7) throw new Error(`版本应为 7（${doc0.version}）`);
        if (JSON.stringify(doc0.frames) !== '[100,200,150,100]') throw new Error(`帧延时不对（${JSON.stringify(doc0.frames)}）`);
        if (doc0.loop !== 0 || !doc0.loopText.includes('无限')) throw new Error(`循环语义不对（${doc0.loop}/${doc0.loopText}）`);
        if (!doc0.timelineShown || doc0.thumbs !== 4) throw new Error(`时间轴不对（shown=${doc0.timelineShown}, thumbs=${doc0.thumbs}）`);
        const ballAt = (x, y) => ev(`(() => {
          const d = window.__compo.doc.composite.getContext('2d').getImageData(${x}, ${y}, 1, 1).data;
          return [d[0], d[1], d[2]];
        })()`);
        const isBall = (p) => p[0] > 200 && p[1] > 180 && p[2] < 120;
        const f0a = await ballAt(16, 45);
        if (!isBall(f0a)) throw new Error(`静止帧球不在 x=16（${JSON.stringify(f0a)}）`);
        // 点第 4 帧缩略图 → 播放头走到 3，画布球移动
        await ui.el('#tl-frames .tl-frame:nth-child(4)');
        await sleep(350);
        const f3 = await ballAt(70, 45);
        const gone = await ballAt(16, 45);
        if (!isBall(f3)) throw new Error(`点帧后球没到 x=70（${JSON.stringify(f3)}）`);
        if (isBall(gone)) throw new Error('x=16 的旧球还在（播放头没换帧）');
        // 重定时：选第 2 帧（延时 200ms）→ 0.5s
        await ui.el('#tl-frames .tl-frame:nth-child(2)');
        await sleep(250);
        await ev(`(() => {
          const inp = document.getElementById('tl-delay');
          inp.value = '0.5';
          inp.dispatchEvent(new Event('change', { bubbles: true }));
        })()`);
        await sleep(500);
        const delays1 = await ev(`window.__compo.doc.layers.find(l => l.animation).animation.frames.map(f => f.delayMs)`);
        if (JSON.stringify(delays1) !== '[100,500,150,100]') throw new Error(`重定时没生效（${JSON.stringify(delays1)}）`);
        // 复制帧（当前播放头 1 → 插到 2，变 5 帧）→ 删帧（回到 4）
        await ui.el('#tl-dup');
        await sleep(500);
        const n5 = await ev(`document.querySelectorAll('#tl-frames .tl-frame').length`);
        if (n5 !== 5) throw new Error(`复制帧后应有 5 帧（${n5}）`);
        await ui.el('#tl-del');
        await sleep(500);
        const afterDel = await ev(`(() => ({
          thumbs: document.querySelectorAll('#tl-frames .tl-frame').length,
          delays: window.__compo.doc.layers.find(l => l.animation).animation.frames.map(f => f.delayMs),
        }))()`);
        if (afterDel.thumbs !== 4) throw new Error(`删帧后应剩 4 帧（${afterDel.thumbs}）`);
        if (JSON.stringify(afterDel.delays) !== '[100,500,150,100]') throw new Error(`删错帧（${JSON.stringify(afterDel.delays)}）`);
        // 播放：动画时钟驱动 animFrames 离开 0
        await ui.el('#tl-play');
        await waitFor(`[...window.__compo.doc.animFrames.values()].some(v => v !== 0)`, 3000, '播放推进帧');
        await ui.el('#tl-play'); // 暂停
        await sleep(150);
        // 导出 GIF → dev 钩子拿到字节 → 页面内用同一个解码器回读
        await ui.el('#btn-export');
        await ev(`(() => {
          const sel = document.getElementById('exp-format');
          sel.value = 'gif';
          sel.dispatchEvent(new Event('change', { bubbles: true }));
        })()`);
        await sleep(300);
        await ui.dialogButton('ok');
        await waitFor(`window.__lastExport && window.__lastExport.name.endsWith('.gif')`, 20000, 'GIF 导出完成');
        // 浏览器原生 ImageDecoder 回读 —— 同时证明 Chromium 与我们编码器一致
        const decoded = await ev(`(async () => {
          const b64 = window.__lastExport.dataUrl.slice(window.__lastExport.dataUrl.indexOf(',') + 1);
          const bin = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
          const dec = new ImageDecoder({ data: bin, type: 'image/gif' });
          await dec.tracks.ready;
          const n = dec.tracks.selectedTrack.frameCount;
          const frames = [];
          for (let i = 0; i < n; i++) frames.push(await dec.decode({ frameIndex: i }));
          const cv = document.createElement('canvas');
          const px = async (f, x, y) => {
            const fr = frames[f].image;
            cv.width = fr.displayWidth; cv.height = fr.displayHeight;
            cv.getContext('2d').drawImage(fr, 0, 0);
            const d = cv.getContext('2d').getImageData(x, y, 1, 1).data;
            return [d[0], d[1], d[2]];
          };
          return { frames: n,
                   delays: frames.map(fr => Math.round((fr.image.duration ?? 0) / 1000)),
                   ball0: await px(0, 16, 45), ball3: await px(3, 70, 45) };
        })()`);
        if (decoded.frames !== 4) throw new Error(`导出帧数不对（${JSON.stringify(decoded)}）`);
        if (JSON.stringify(decoded.delays) !== '[100,500,150,100]') throw new Error(`导出延时没保持（${JSON.stringify(decoded.delays)}）`);
        if (!isBall(decoded.ball0) || !isBall(decoded.ball3)) throw new Error(`导出的球位置不对（${JSON.stringify(decoded.ball0)} / ${JSON.stringify(decoded.ball3)}）`);
        return `导入 4 帧 ✓ v7+延时+循环 ✓ 点帧走画布 ✓ 重定时（500ms）✓ 复制/删帧 ✓ 播放推进 ✓ 导出闭环（4 帧、球位置逐帧正确）✓`;
      },
    },
    {
      id: 'retouch-lens-effects',
      industry: '修图',
      brief: '镜头光效（CPU 移植 Compositor 1.5.7 Lens Effects）：暗景+灯 → 变形宽银幕耀斑（蓝移横纹）→ 星芒 → 焦外光斑，全部从画面自身光线生成',
      file: null,
      async run() {
        await waitFor(`!document.getElementById('start-overlay').hidden`, 8000, 'welcome');
        await ui.el('#wc-new');
        await sleep(400);
        await ev(`(() => {
          const wrap = window.__ui.openWrap();
          if (!wrap) throw new Error('新建文档对话框没有出现');
          wrap.querySelector('#nd-w').value = '400';
          wrap.querySelector('#nd-h').value = '300';
          wrap.querySelector('#nd-bg').value = 'white';
          wrap.querySelector('[data-act="ok"]').click();
        })()`);
        await waitFor(`window.__compo.doc.manifest && window.__compo.doc.manifest.canvas.width === 400`, 15000, '新文档就绪');
        await sleep(500);
        // 暗背景铺满
        await ev(`(() => {
          const fg = document.getElementById('fg-color');
          fg.value = '#16161c';
          fg.dispatchEvent(new Event('input', { bubbles: true }));
          fg.dispatchEvent(new Event('change', { bubbles: true }));
        })()`);
        await ui.tool('shape-rect');
        const bgPts = await ev(`(() => {
          const C = window.__compo;
          return { a: C.viewport.toScreen(0, 0), b: C.viewport.toScreen(400, 300) };
        })()`);
        await ui.drag(bgPts.a.x, bgPts.a.y, bgPts.b.x, bgPts.b.y, 5);
        await sleep(500);
        // 灯（12px 亮点，中心 200,150——真实路灯在画面里就这么大）
        await ev(`(() => {
          const fg = document.getElementById('fg-color');
          fg.value = '#fff4dc';
          fg.dispatchEvent(new Event('input', { bubbles: true }));
          fg.dispatchEvent(new Event('change', { bubbles: true }));
        })()`);
        await ui.tool('shape-ellipse');
        const lampPts = await ev(`(() => {
          const C = window.__compo;
          return { a: C.viewport.toScreen(194, 144), b: C.viewport.toScreen(206, 156) };
        })()`);
        await ui.drag(lampPts.a.x, lampPts.a.y, lampPts.b.x, lampPts.b.y, 5);
        await sleep(600);
        const probe = (x, y) => ev(`(() => {
          const d = window.__compo.doc.composite.getContext('2d').getImageData(${x}, ${y}, 1, 1).data;
          return [d[0], d[1], d[2]];
        })()`);
        const lampPx = await probe(200, 150);
        if (lampPx[0] < 200) throw new Error(`灯没有画上（${JSON.stringify(lampPx)}）`);
        // 镜头光效调整层（下拉 → 对话框，默认变形宽银幕耀斑）
        await ev(`(() => {
          const sel = document.getElementById('btn-add-adjustment');
          sel.value = 'lens-effects';
          sel.dispatchEvent(new Event('change', { bubbles: true }));
          sel.value = '';
        })()`);
        await waitFor(`window.__compo.doc.layers.some(l => l.adjustment?.type === 'lens-effects')`, 8000, '镜头光效层建立');
        await sleep(600);
        const setSlider = (idx, v) => ev(`(() => {
          const wrap = window.__ui.openWrap();
          if (!wrap) throw new Error('光效对话框没开');
          const sliders = [...wrap.querySelectorAll('input[type="range"]')];
          const s = sliders[${idx}];
          if (!s) throw new Error('滑杆 ' + ${idx} + ' 不存在（共 ' + sliders.length + '）');
          s.value = String(${v});
          s.dispatchEvent(new Event('input', { bubbles: true }));
        })()`);
        // anamorphic 默认参数下横纹已可见；把强度/长度推高再探
        await setSlider(1, 90); // 强度
        await setSlider(2, 90); // 长度
        await sleep(900);
        const streak = await probe(340, 150);
        const offRow = await probe(340, 96);
        if (!(streak[2] >= 8 && streak[2] > streak[0])) throw new Error(`横向蓝移耀斑没出现（@340,150: ${JSON.stringify(streak)}）`);
        if (offRow[2] > 45) throw new Error(`灯行之外被污染（@340,96: ${JSON.stringify(offRow)}）`);
        // 切星芒：射线处亮于两射线之间
        await ev(`(() => {
          const wrap = window.__ui.openWrap();
          const sel = wrap.querySelector('select');
          sel.value = 'starburst';
          sel.dispatchEvent(new Event('change', { bubbles: true }));
        })()`);
        await sleep(400);
        await setSlider(1, 100); // 星芒强度
        await setSlider(2, 40); // 长度（% 长边）
        await setSlider(3, 0); // 角度归零 → 水平/垂直芒，探针走 0° 轴
        await ev(`(() => {
          const wrap = window.__ui.openWrap();
          const selects = wrap.querySelectorAll('select');
          if (selects.length < 2) throw new Error('芒数选择器没出现');
          selects[1].value = '4'; // 只留 0°/90° 两对芒，45° 处离芒最远
          selects[1].dispatchEvent(new Event('change', { bubbles: true }));
        })()`);
        await sleep(900);
        const ray = await probe(228, 150);
        const between = await probe(214, 131);
        const sum = (p) => p[0] + p[1] + p[2];
        if (sum(ray) < sum(between) + 12) throw new Error(`星芒不分明（射线 ${JSON.stringify(ray)} vs 其间 ${JSON.stringify(between)}）`);
        // 切焦外：光斑盘内亮、盘外暗
        await ev(`(() => {
          const wrap = window.__ui.openWrap();
          const sel = wrap.querySelector('select');
          sel.value = 'bokeh';
          sel.dispatchEvent(new Event('change', { bubbles: true }));
        })()`);
        await sleep(400);
        await setSlider(0, 4); // 光斑半径 %（bokeh 的第一个滑杆）
        await sleep(900);
        const inner = await probe(214, 150);
        const outside = await probe(250, 150);
        if (sum(inner) < sum(outside) + 20) throw new Error(`焦外盘不成立（内 ${JSON.stringify(inner)} vs 外 ${JSON.stringify(outside)}）`);
        await ui.dialogButton('ok');
        await sleep(400);
        const adj = await ev(`(() => {
          const l = window.__compo.doc.layers.find(x => x.adjustment?.type === 'lens-effects');
          return { effect: l?.adjustment?.effect, shape: l?.adjustment?.bokehShape };
        })()`);
        if (adj.effect !== 'bokeh') throw new Error(`关闭后效果状态没保持（${JSON.stringify(adj)}）`);
        return `耀斑蓝移（B ${streak[2]} > R ${streak[0]}）✓ 行外干净 ✓ 星芒分明（${sum(ray)} vs ${sum(between)}）✓ 焦外盘（${sum(inner)} vs ${sum(outside)}）✓ 对话框换效果保持 ✓`;
      },
    },
  ];
}
