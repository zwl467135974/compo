/**
 * 图层 › 手绘肖像… — photo → painted portrait, the editor's entry (the
 * iteration list's §5): the portrait line as the owner runs it from here.
 *
 * The editor never calls the op channel. It lays the batch out with the
 * command's own `paintedPortraitOps` and runs it through `runPortraitOps` —
 * each op through the planner the op channel uses — on a working copy of the
 * stack, and commits it with one undo step once every file is written. So
 * what this dialog writes and what `compo painted-portrait` writes are the
 * same layers, named, ordered and recorded the same way (as the owner's), and
 * the owner reviews them layer by layer and corrects them here.
 *
 * The parse is an undo step of its own before the batch: it stays on the
 * photo when the batch is refused, as the face-paint panel leaves it.
 *
 * The strokes are baked through the paint engine — the batch's own ink
 * (`bake: "native"`). The engine is warmed at boot; when it did not load the
 * dialog refuses before anything is laid, the parse included. It does not
 * stand in with the shared brush, as 顺着场铺笔触… does: one ink under a
 * recipe that names it is the point of the batch's.
 *
 * What is specific to one photograph (the points of a necklace, the boxes
 * the line-art rules skip, the region knobs) is given as JSON: no measurement
 * finds it, and a form for each point would be a worse tool than the picture.
 */
import { paintedPortraitOps, type PaintedPortraitParams } from '../../src/painted-portrait.js';
import { portraitFileRgba, portraitOpLabel, runPortraitOps, type PortraitRunHost } from '../../src/paint/portrait-run.js';
import type { PortraitGlazeParams } from '../../src/paint/portrait-glaze.js';
import { encodeRgbaPng } from '../../src/channel-pack.js';
import type { Manifest } from '../../src/types.js';
import type { DocumentModel } from './document.js';
import type { ToneBandsDeps } from './solid.js';
import { loadLayerPicture } from './compare.js';
import { openShell } from './dialogs.js';
import { row, shortId } from './solid.js';
import { parseFaceMaskWeb } from './ml-parse-web.js';
import { rleEncodeFaceParse } from '../../src/paint/face-parse-core.js';
import { portraitPlatform } from './portrait-platform.js';
import { warmV2 } from './v2-brush.js';

/** let the page paint a status line before a synchronous kernel blocks it */
const tick = (ms = 40): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** PNG bytes as the data URL the backend writes */
const pngDataUrl = (bytes: Uint8Array): Promise<string> => new Promise<string>((done, fail) => {
  const reader = new FileReader();
  reader.onload = () => done(String(reader.result));
  reader.onerror = () => fail(reader.error ?? new Error('PNG 读不回来'));
  reader.readAsDataURL(new Blob([bytes as unknown as BlobPart], { type: 'image/png' }));
});

const GLAZES = [['cloth', '上衣'], ['hair', '头发'], ['skin', '肤色']] as const;
const GLAZE_KEYS = ['levels', 'step', 'sigma', 'range', 'edge', 'glazes'] as const;
/** what the JSON box may hold: everything of the batch's parameters the form does not own */
const EXTRA_KEYS = ['names', 'regions', 'jewellery', 'hueTint', 'inkRules', 'keepInkVisible', 'above', 'detail', 'glaze'] as const;

/** 图层 › 手绘肖像… — `withUndo` recomposes the canvas by itself once the layers land. */
export function openPaintedPortraitDialog(deps: ToneBandsDeps): void {
  const { doc } = deps;
  const m = doc.manifest;
  if (!m) return;
  if (!doc.dir) {
    deps.toast('先保存项目——肖像的图层要写进项目文件夹', 4000);
    return;
  }
  const sources = doc.layers.filter((l) => l.kind === 'image' && !l.isGroup && l.imageFile);
  if (sources.length === 0) {
    deps.toast('没有带像素的图层可作照片');
    return;
  }
  const { body, close } = openShell('手绘肖像');
  const dialog = body.closest('.dialog') as HTMLElement;

  const sourceSel = document.createElement('select');
  sourceSel.className = 'dlg-input';
  for (const l of sources) {
    const o = document.createElement('option');
    o.value = l.id;
    o.textContent = `${l.name ?? l.id}${l.faceParse ? ' · 已解析' : ''}`;
    sourceSel.append(o);
  }
  const active = sources.find((l) => l.id === deps.activeLayerId());
  // the photo first: the active layer when it is parsed, else a parsed layer, else one named like a photo
  // (as the face-paint panel reads it), else the bottom-most picture — the line art lies over the photo, and
  // is usually what is active when the command is reached for
  const photoNamed = sources.find((l) => /photo|照片|底稿/i.test(l.name ?? l.id));
  sourceSel.value = (sources.find((l) => l.id === active?.id && l.faceParse) ?? sources.find((l) => l.faceParse) ?? photoNamed ?? sources[0]).id;
  row(body, '照片图层', sourceSel);

  const inkSel = document.createElement('select');
  inkSel.className = 'dlg-input';
  const none = document.createElement('option');
  none.value = '';
  none.textContent = '（无——没有线稿可以对齐）';
  const fillInk = (): void => {
    const was = inkSel.value;
    inkSel.textContent = '';
    inkSel.append(none);
    for (const l of sources) {
      if (l.id === sourceSel.value) continue;
      const o = document.createElement('option');
      o.value = l.id;
      o.textContent = l.name ?? l.id;
      inkSel.append(o);
    }
    // what was chosen stays (nothing chosen is not a choice); else a layer named like line art, else none
    inkSel.value = was !== '' && Array.from(inkSel.options).some((o) => o.value === was) ? was
      : sources.find((l) => l.id !== sourceSel.value && /ink|线稿/i.test(l.name ?? l.id))?.id ?? '';
  };
  fillInk();
  row(body, '线稿图层（只读）', inkSel);

  const nameIn = document.createElement('input');
  nameIn.className = 'dlg-input';
  nameIn.value = doc.layers.some((l) => l.id === 'painted' || l.id.startsWith('painted-')) ? shortId('painted') : 'painted';
  row(body, '层名前缀', nameIn);

  const seedIn = document.createElement('input');
  seedIn.className = 'dlg-input';
  seedIn.type = 'number';
  seedIn.min = '0';
  seedIn.value = '7';
  seedIn.style.width = '90px';
  row(body, '种子', seedIn);

  const check = (label: string, on: boolean): HTMLInputElement => {
    const c = document.createElement('input');
    c.type = 'checkbox';
    c.checked = on;
    const wrap = document.createElement('label');
    wrap.className = 'dlg-inline';
    wrap.style.marginRight = '14px';
    wrap.append(c, document.createTextNode(` ${label}`));
    return c;
  };
  const line = (label: string, boxes: HTMLInputElement[]): void => {
    const div = document.createElement('div');
    div.style.cssText = 'display:flex; align-items:center; margin:4px 0 8px;';
    const span = document.createElement('span');
    span.textContent = label;
    span.style.marginRight = '10px';
    div.append(span, ...boxes.map((c) => c.parentElement!));
    body.append(div);
  };
  const strokesC = check('笔触', true);
  const featuresC = check('五官与珠宝', true);
  const inkC = check('线稿', true);
  const detailC = check('眼睛细部', true);
  line('画哪些阶段', [strokesC, featuresC, inkC, detailC]);
  const glazeC = GLAZES.map(([region, title]) => [region, check(title, true)] as const);
  line('罩染哪些区域', glazeC.map(([, c]) => c));

  const rectIn = document.createElement('input');
  rectIn.className = 'dlg-input';
  rectIn.placeholder = 'x,y,w,h —— 留空解析整张';
  row(body, '解析框（画布像素；围着主体解析得更干净）', rectIn);

  const reparseC = document.createElement('input');
  reparseC.type = 'checkbox';
  const reparseRow = document.createElement('label');
  reparseRow.className = 'dlg-inline';
  reparseRow.style.marginBottom = '6px';
  reparseRow.append(reparseC, document.createTextNode(' 重新解析（照片已有解析时；填了解析框就一定要重新解析）'));
  body.append(reparseRow);

  const extraIn = document.createElement('textarea');
  extraIn.className = 'dlg-input';
  extraIn.rows = 3;
  extraIn.spellcheck = false;
  extraIn.placeholder = `可选：${EXTRA_KEYS.join('、')} —— 如 {"jewellery": {"stones": [{"x": 519, "y": 627, "r": 2.7}]}, "regions": {"bottomProbe": [600, 840]}}`;
  extraIn.style.fontFamily = 'ui-monospace, monospace';
  extraIn.style.fontSize = '11px';
  row(body, '其余参数（JSON，批次的参数名）', extraIn);

  const say = document.createElement('p');
  say.className = 'hint';
  body.append(say);
  const glazed = (): string => glazeC.filter(([, c]) => c.checked).map(([r]) => r).join();
  const note = (): void => {
    const source = doc.layers.find((l) => l.id === sourceSel.value);
    inkC.disabled = inkSel.value === '';
    // the eyes' detail is laid over the glazed skin: nowhere to sit without it
    detailC.disabled = !glazeC[2][1].checked;
    if (detailC.disabled) detailC.checked = false;
    say.textContent = source?.faceParse && !reparseC.checked && !rectIn.value.trim()
      ? '照片已有解析，直接使用。照片的像素只被测量，不被复制；每个图层都带配方，可以逐层审阅。'
      : '照片还没有解析（或要重新解析）：确定时在编辑器里解析（人脸解析模型，约 50 MB，首次会加载）。';
  };
  sourceSel.addEventListener('change', () => { fillInk(); note(); });
  inkSel.addEventListener('change', note);
  reparseC.addEventListener('change', note);
  rectIn.addEventListener('change', note);
  for (const [, c] of glazeC) c.addEventListener('change', note);
  note();

  const ok = dialog.querySelector('[data-act="ok"]') as HTMLButtonElement;
  ok.addEventListener('click', () => {
    ok.disabled = true;
    ok.textContent = '画着…';
    void (async () => {
      const W = m.canvas.width;
      const H = m.canvas.height;
      const step = async (text: string): Promise<void> => { say.textContent = text; await tick(); };
      const named = (id: string): string => doc.layers.find((l) => l.id === id)?.name ?? id;

      // ---- the form, as the batch's parameters ----
      const sourceId = sourceSel.value;
      const photo = doc.layers.find((l) => l.id === sourceId)!;
      const id = nameIn.value.trim() || 'painted';
      if (!/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(id)) throw new Error('层名前缀只能是字母、数字、- 和 _');
      if (doc.layers.some((l) => l.id === id || l.id.startsWith(`${id}-`))) throw new Error(`已经有一层叫「${id}…」了——换一个层名前缀`);
      const seed = Math.max(0, Math.min(2147483647, Math.round(Number(seedIn.value) || 7)));
      let extra: Record<string, unknown> = {};
      if (extraIn.value.trim()) {
        try { extra = JSON.parse(extraIn.value) as Record<string, unknown>; } catch (e) { throw new Error(`「其余参数」不是合法的 JSON：${e instanceof Error ? e.message : String(e)}`); }
        if (typeof extra !== 'object' || extra === null || Array.isArray(extra)) throw new Error('「其余参数」要是一个 JSON 对象');
        const unknown = Object.keys(extra).filter((k) => !(EXTRA_KEYS as readonly string[]).includes(k));
        if (unknown.length) throw new Error(`「其余参数」里没有 ${unknown.map((k) => `"${k}"`).join('、')}——可以给的是：${EXTRA_KEYS.join('、')}`);
      }
      const on = glazeC.filter(([, c]) => c.checked).map(([r]) => r);
      let glaze: PaintedPortraitParams['glaze'];
      if (extra.glaze !== undefined) {
        const g = extra.glaze;
        if (typeof g !== 'object' || g === null || Array.isArray(g)) throw new Error('glaze 在这里是一个对象：罩染的旋钮（levels、step、sigma、range、edge、glazes）——罩染哪些区域由上面的勾选框决定');
        const bad = Object.keys(g).filter((k) => !(GLAZE_KEYS as readonly string[]).includes(k));
        if (bad.length) throw new Error(`glaze 里没有 ${bad.map((k) => `"${k}"`).join('、')}——可以给的是：${GLAZE_KEYS.join('、')}`);
        if (!on.length) throw new Error('没有勾选任何罩染区域，却给了罩染的旋钮');
        glaze = { regions: on, ...(g as PortraitGlazeParams) };
      } else glaze = on.length === GLAZES.length ? undefined : on.length ? { regions: on } : false;
      const { glaze: _g, ...rest } = extra;
      const params: PaintedPortraitParams = {
        source: sourceId, ...(inkC.checked && inkSel.value ? { ink: inkSel.value } : {}), id, seed,
        stages: { strokes: strokesC.checked, features: featuresC.checked, ink: inkC.checked && !!inkSel.value, ...(detailC.checked ? {} : { detail: false }) },
        ...(glaze !== undefined ? { glaze } : {}),
        ...rest,
      };

      // ---- the parse: the photo's own, else one run here and kept on the photo ----
      const rectText = rectIn.value.trim();
      let rect: { x: number; y: number; w: number; h: number } | null = null;
      if (rectText) {
        const p = rectText.split(',').map((s) => Number(s.trim()));
        if (p.length !== 4 || !p.every(Number.isInteger) || p[2] < 1 || p[3] < 1 || p[0] < 0 || p[1] < 0 || p[0] + p[2] > W || p[1] + p[3] > H) {
          throw new Error(`解析框要写成 x,y,w,h，并且在 ${W}×${H} 的画布之内`);
        }
        rect = { x: p[0]!, y: p[1]!, w: p[2]!, h: p[3]! };
      }
      // the strokes are the paint engine's to bake (the batch's `bake: "native"`): the engine is warmed at
      // boot — when it did not load, refuse here, before the parse is laid as an undo step of its own
      const engine = await warmV2();
      if (!engine) throw new Error('绘画引擎没有加载出来——手绘肖像的笔画由它烘焙。重新打开应用再试');
      const host: PortraitRunHost = {
        picture: async (layerId, what) => {
          const layer = doc.layers.find((l) => l.id === layerId);
          if (!layer) throw new Error(`${what}: 没有图层「${layerId}」`);
          if (layer.transform?.rotation) throw new Error(`图层「${named(layerId)}」有旋转：先栅格化变换——肖像的 op 读的是原样坐在画布尺寸上的图`);
          const pic = await loadLayerPicture(doc, layerId);
          if (!pic) throw new Error(`${what}: 读不到图层「${named(layerId)}」的像素`);
          return pic.getContext('2d')!.getImageData(0, 0, W, H).data;
        },
        step: async (op) => { await step(`正在：${portraitOpLabel(op)}${'id' in op && typeof op.id === 'string' ? `「${op.id}」` : ''}…`); },
        engine,
        progress: (done, total) => { say.textContent = `烘焙笔画… ${done} / ${total} 笔`; },
      };
      await step('读照片…');
      if (!photo.faceParse || reparseC.checked || rect) {
        const d = await host.picture(sourceId, 'faceParse');
        await step('人脸解析中（模型约 50 MB，首次会加载）…');
        const parse = await parseFaceMaskWeb(d, W, H, rect);
        if (!parse) throw new Error('人脸解析模型不在（models/face-parse-r18.onnx，随应用安装）——让 agent 跑 faceParse { id, rect }，或装上模型');
        doc.withUndo('人脸解析', (mm) => {
          photo.faceParse = { W: parse.W, H: parse.H, rle: rleEncodeFaceParse(parse.labels) };
          if ((mm.version as number) < 20) mm.version = 20;
        });
      }

      // ---- the batch, laid out by the command's own hand ----
      const ops = paintedPortraitOps(params, doc.layers);
      if (ops.some((o) => o.op === 'faceParse')) throw new Error('照片还没有解析——填一个解析框，或让 agent 跑 faceParse');
      // no file the batch is about to write may lie in the project already (the op channel refuses the same)
      const taken = (await doc.listProjectFolder('images')).filter((f) => f === `${id}.png` || f.startsWith(`${id}.`) || f.startsWith(`${id}-`));
      if (taken.length) throw new Error(`项目里已经有「images/${taken[0]}」——换一个层名前缀`);
      const working = { layers: [...doc.layers], canvas: { width: W, height: H }, version: m.version };
      const run = await runPortraitOps(ops, working, host, portraitPlatform, 'owner');

      // ---- the files, then the stack: one undo step ----
      await step(`写入 ${run.files.length} 个文件…`);
      for (const f of run.files) {
        const dataUrl = await pngDataUrl(await encodeRgbaPng(portraitFileRgba(f.pixels, W, H), W, H));
        await doc.backendWriteImage(f.file, dataUrl);
        doc.attachAsset(f.file, dataUrl);
      }
      const made = working.layers.length - doc.layers.length;
      doc.withUndo('手绘肖像', (mm: Manifest) => {
        mm.layers.splice(0, mm.layers.length, ...working.layers);
        if ((mm.version as number) < working.version) mm.version = working.version;
      });
      close();
      deps.toast(`已画好：${made} 个图层，前缀「${id}」——逐层审阅，每层都带配方`, 6000);
    })().catch((e: unknown) => {
      ok.disabled = false;
      ok.textContent = '确定';
      say.textContent = `失败：${e instanceof Error ? e.message : String(e)}`;
      deps.toast(`手绘肖像失败：${e instanceof Error ? e.message : String(e)}`, 8000);
    });
  });
}
