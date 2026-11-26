/**
 * The solid-colour layer and tone bands — the editor side (the iteration
 * list's 3.8). A flat colour with a mask is a number, not a full-size image:
 *   纯色…       a new solid layer, or a solid's colour changed on double-click
 *   色调分带…   a region's shading measured as a luminance→colour curve and
 *               written as solid layers — the op's kernel (`src/paint/
 *               tone-bands.ts`), landed through the document model
 *
 * The editor never calls the op channel: it imports the kernel and writes
 * the mask files and the layer records itself. A solid layer needs format
 * version 25; both commands move the document there.
 */
import { autoLevels, grayPlane, lumaField, pruneStops, rampMask, toneCurve } from '../../src/paint/tone-bands.js';
import type { Layer, LayerRecipe, Manifest } from '../../src/types.js';
import type { DocumentModel } from './document.js';
import { loadLayerPicture } from './compare.js';
import { openShell } from './dialogs.js';

const hexOf = (c: number[]): string => '#' + c.map((v) => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, '0')).join('');
const rgbOf = (hex: string): [number, number, number] => [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)];

/** the document can hold a solid layer from here on */
function allowSolids(m: Manifest): void {
  if ((m.version as number) < 25) m.version = 25;
}

export const row = (parent: HTMLElement, label: string, el: HTMLElement): void => {
  const r = document.createElement('label');
  r.className = 'dlg-row';
  r.style.marginBottom = '6px';
  const s = document.createElement('span');
  s.textContent = label;
  r.append(s, el);
  parent.append(r);
};

export const shortId = (prefix: string): string =>
  `${prefix}-${Array.from(crypto.getRandomValues(new Uint8Array(4))).map((b) => b.toString(16).padStart(2, '0')).join('')}`;

/** The regions a measuring dialog offers: the whole canvas, the current
 *  selection, and every other layer's mask or own transparency. */
export function fillRegionOptions(select: HTMLSelectElement, doc: DocumentModel, excludeId: string | null, wholeLabel = '整个画布'): void {
  select.textContent = '';
  const add = (value: string, text: string): void => {
    const o = document.createElement('option');
    o.value = value;
    o.textContent = text;
    select.append(o);
  };
  add('', wholeLabel);
  add('selection', '当前选区');
  for (const l of doc.layers) {
    if (l.id === excludeId || l.isGroup) continue;
    const name = l.name ?? l.id;
    if (l.mask?.file) add(`mask:${l.id}`, `「${name}」的蒙版`);
    if (l.kind === 'image' && l.imageFile) add(`alpha:${l.id}`, `「${name}」的透明度`);
  }
}

/** The region a dialog was asked for, as a 0..1 plane at document size —
 *  null for the whole canvas. */
export async function regionPlane(doc: DocumentModel, ask: string, selectionPlane: () => Promise<Uint8Array | null>, W: number, H: number): Promise<Float32Array | null> {
  if (!ask) return null;
  let plane: ArrayLike<number> | null = null;
  if (ask === 'selection') {
    plane = await selectionPlane();
    if (!plane) throw new Error('当前没有选区');
  } else {
    const [channel, id] = ask.split(':');
    const layer = doc.layers.find((l) => l.id === id);
    if (!layer) throw new Error('找不到这个图层');
    if (channel === 'mask' && layer.mask?.file) {
      const bmp = await doc.readProjectBitmap(layer.mask.file);
      const cv = document.createElement('canvas');
      cv.width = W;
      cv.height = H;
      const cx = cv.getContext('2d')!;
      cx.imageSmoothingQuality = 'high';
      cx.imageSmoothingEnabled = bmp.width !== W || bmp.height !== H;
      cx.drawImage(bmp, 0, 0, W, H);
      bmp.close();
      plane = cx.getImageData(0, 0, W, H).data;
    } else if (channel === 'alpha') {
      const pic = await loadLayerPicture(doc, id);
      if (!pic) throw new Error('读不到这个图层');
      plane = pic.getContext('2d')!.getImageData(0, 0, W, H).data;
    }
  }
  if (!plane || plane.length < W * H) throw new Error('读不到这个区域');
  // a mask plane is gray in RGB; an alpha plane is its alpha — one pass,
  // read by which channel was asked
  const alpha = ask.startsWith('alpha:');
  const weight = new Float32Array(W * H);
  for (let p = 0; p < weight.length; p++) weight[p] = plane[alpha ? p * 4 + 3 : p * 4] / 255;
  return weight;
}

/** 图层 › 纯色… — a new solid layer above the active one, its colour chosen
 *  live; or, with `layerId`, that solid's colour. */
export function openSolidColorDialog(doc: DocumentModel, opts: { layerId?: string; initial?: [number, number, number]; fg?: [number, number, number] }): void {
  const m = doc.manifest;
  if (!m) return;
  const editing = opts.layerId !== undefined ? doc.layers.find((l) => l.id === opts.layerId) : undefined;
  if (opts.layerId !== undefined && (!editing || editing.kind !== 'solid')) return;
  const before = doc.snapshot();
  let created: Layer | null = null;
  const wasActive = doc.activeLayerId;
  if (!editing) {
    const at = doc.layers.findIndex((l) => l.id === doc.activeLayerId);
    created = {
      id: shortId('solid'), name: '纯色', kind: 'solid',
      solid: { color: [...(opts.initial ?? opts.fg ?? [128, 128, 128])] },
    } as Layer;
    allowSolids(m);
    // in the document from the first frame, so the colour is seen as it is
    // chosen; cancel puts the manifest back
    m.layers.splice(at < 0 ? m.layers.length : at + 1, 0, created);
    // PS: a new layer becomes the active one, so 添加图层蒙版 / 剪贴 land on it
    doc.activeLayerId = created.id;
    doc.notify();
    doc.recompose();
  }
  const target = editing ?? created!;
  const { body, close } = openShell(editing ? '纯色颜色' : '纯色');
  const picker = document.createElement('input');
  picker.type = 'color';
  picker.value = hexOf(target.solid!.color);
  picker.style.width = '64px';
  picker.style.height = '32px';
  const hex = document.createElement('input');
  hex.className = 'dlg-input';
  hex.value = picker.value;
  const apply = (c: [number, number, number]): void => {
    target.solid!.color = c;
    doc.recompose();
  };
  picker.addEventListener('input', () => {
    hex.value = picker.value;
    apply(rgbOf(picker.value));
  });
  hex.addEventListener('change', () => {
    if (/^#[0-9a-fA-F]{6}$/.test(hex.value)) {
      picker.value = hex.value.toLowerCase();
      apply(rgbOf(picker.value));
    } else {
      hex.value = picker.value;
    }
  });
  const line = document.createElement('div');
  line.className = 'dlg-inline';
  line.append(picker, hex);
  row(body, '颜色', line);
  const hint = document.createElement('p');
  hint.className = 'hint';
  hint.textContent = editing
    ? '颜色即时生效。取消恢复原色。'
    : '纯色图层铺满画布（v25）——它是一个数字，不是一张图。可加蒙版、剪贴，双击缩略图改色。';
  body.append(hint);
  const finish = (accept: boolean): void => {
    if (accept) {
      doc.pushManifestHistory(before, editing ? '纯色颜色' : '新建纯色图层');
    } else {
      doc.manifest = JSON.parse(before);
      if (created) doc.activeLayerId = wasActive;
    }
    doc.notify();
    doc.recompose();
    close();
  };
  body.closest('.dialog')!.querySelector('[data-act="ok"]')!.addEventListener('click', () => finish(true));
  body.closest('.dialog')!.querySelector('[data-act="cancel"]')!.addEventListener('click', () => finish(false));
}

export interface ToneBandsDeps {
  doc: DocumentModel;
  activeLayerId: () => string | null;
  /** the active selection as a doc-space plane (0..255), null when there is none */
  selectionPlane: () => Promise<Uint8Array | null>;
  toast: (text: string, holdMs?: number) => void;
}

/** 图层 › 色调分带… — measure a region's luminance→colour curve and write
 *  it as solid layers: a base in the darkest stop's colour over the region,
 *  one clipped layer per further stop. With `recipe`, the dialog opens again
 *  set from a layer's recipe (the iteration list's 3.10). */
export function openToneBandsDialog(deps: ToneBandsDeps, opts: { recipe?: LayerRecipe } = {}): void {
  const { doc } = deps;
  const m = doc.manifest;
  if (!m) return;
  if (!doc.dir) {
    deps.toast('先保存项目——色层的蒙版要写进项目文件夹', 4000);
    return;
  }
  const sources = doc.layers.filter((l) => l.kind === 'image' && !l.isGroup && l.imageFile);
  if (sources.length === 0) {
    deps.toast('没有带像素的图层可作来源');
    return;
  }
  const { body, close } = openShell('色调分带');
  const dialog = body.closest('.dialog') as HTMLElement;

  const sourceSel = document.createElement('select');
  sourceSel.className = 'dlg-input';
  for (const l of sources) {
    const o = document.createElement('option');
    o.value = l.id;
    o.textContent = l.name ?? l.id;
    sourceSel.append(o);
  }
  sourceSel.value = sources.find((l) => l.id === deps.activeLayerId())?.id ?? sources[sources.length - 1].id;
  row(body, '来源图层', sourceSel);

  const regionSel = document.createElement('select');
  regionSel.className = 'dlg-input';
  const buildRegions = (): void => fillRegionOptions(regionSel, doc, sourceSel.value);
  buildRegions();
  sourceSel.addEventListener('change', () => {
    buildRegions();
    void refresh();
  });
  row(body, '区域', regionSel);

  const stopsIn = document.createElement('input');
  stopsIn.className = 'dlg-input';
  stopsIn.type = 'number';
  stopsIn.min = '2';
  stopsIn.max = '12';
  stopsIn.value = '6';
  row(body, '色阶数', stopsIn);

  const blurIn = document.createElement('input');
  blurIn.className = 'dlg-input';
  blurIn.type = 'number';
  blurIn.min = '0';
  blurIn.max = '200';
  blurIn.value = '4';
  row(body, '平滑（px）', blurIn);

  const nameIn = document.createElement('input');
  nameIn.className = 'dlg-input';
  const defaultName = (): string => (doc.layers.find((l) => l.id === sourceSel.value)?.name ?? '色调').replace(/[·]/g, '');
  nameIn.value = defaultName();
  sourceSel.addEventListener('change', () => { nameIn.value = defaultName(); });
  row(body, '名称', nameIn);

  const clipRow = document.createElement('label');
  clipRow.className = 'dlg-inline';
  clipRow.style.marginBottom = '6px';
  const clip = document.createElement('input');
  clip.type = 'checkbox';
  clip.checked = true;
  clipRow.append(clip, document.createTextNode(' 色阶层剪贴到底色层（动底色层的蒙版，整片一起动）'));
  body.append(clipRow);
  if (opts.recipe?.op === 'toneBands') {
    // every control takes the recorded value: the op's own arguments are
    // what a re-run needs, the curve it measured stays a record
    const p = opts.recipe.params as Record<string, unknown>;
    const has = (sel: HTMLSelectElement, value: string): boolean => [...sel.options].some((o) => o.value === value);
    if (typeof p.source === 'string' && has(sourceSel, p.source)) sourceSel.value = p.source;
    buildRegions();
    const mask = p.mask as { layer: string; channel?: string } | undefined;
    const ask = mask ? `${mask.channel === 'alpha' ? 'alpha' : 'mask'}:${mask.layer}` : '';
    if (has(regionSel, ask)) regionSel.value = ask;
    const bands = typeof p.bands === 'number' ? p.bands : Array.isArray(p.levels) ? p.levels.length : 6;
    stopsIn.value = String(Math.max(2, Math.min(12, bands)));
    if (typeof p.blur === 'number') blurIn.value = String(p.blur);
    clip.checked = p.clip !== false;
    if (typeof p.name === 'string') nameIn.value = p.name;
  }

  // the measured curve as swatches, one per stop
  const strip = document.createElement('div');
  strip.style.cssText = 'display:flex; gap:4px; min-height:44px; margin:4px 0 6px; flex-wrap:wrap;';
  const say = document.createElement('p');
  say.className = 'hint';
  body.append(strip, say);

  const W = m.canvas.width;
  const H = m.canvas.height;
  /** what a run reads: the source's pixels and the region's weight, kept while the dialog is open */
  let cache: Promise<{ d: Uint8ClampedArray; weight: Float32Array | null }> | null = null;
  let key = '';
  const load = (): Promise<{ d: Uint8ClampedArray; weight: Float32Array | null }> => {
    const k = `${sourceSel.value}|${regionSel.value}`;
    if (cache && k === key) return cache;
    key = k;
    cache = (async () => {
      const picture = await loadLayerPicture(doc, sourceSel.value);
      if (!picture) throw new Error('读不到来源图层的像素');
      const d = picture.getContext('2d')!.getImageData(0, 0, W, H).data;
      const weight = await regionPlane(doc, regionSel.value, deps.selectionPlane, W, H);
      return { d, weight };
    })().catch((e: unknown) => {
      cache = null;
      key = '';
      throw e;
    });
    return cache;
  };
  interface Reading { field: Float32Array; levels: number[]; stops: ReturnType<typeof toneCurve>; d: Uint8ClampedArray; weight: Float32Array | null }
  let reading: Reading | null = null;
  let run = 0;
  const refresh = async (): Promise<void> => {
    const my = ++run;
    const stops = Math.max(2, Math.min(12, Math.round(Number(stopsIn.value) || 6)));
    const blur = Math.max(0, Number(blurIn.value) || 0);
    strip.textContent = '';
    try {
      const { d, weight } = await load();
      const field = lumaField(d, W, H, blur);
      const levels = autoLevels(field, weight, stops);
      // stops that measured the previous stop's colour carry no plate of their own
      const curve = pruneStops(toneCurve(d, field, weight, levels));
      if (my !== run) return;
      reading = { field, levels: curve.map((s) => s.level), stops: curve, d, weight };
      for (const s of curve) {
        const sw = document.createElement('div');
        sw.style.cssText = 'width:44px; text-align:center; font-size:11px; color:var(--text-dim);';
        const chip = document.createElement('div');
        chip.style.cssText = `height:22px; border-radius:3px; background:${hexOf(s.color)}; border:1px solid var(--line);`;
        sw.append(chip, document.createTextNode(`${Math.round(s.level)}`));
        strip.append(sw);
      }
      const wanted = Math.max(2, Math.min(12, Math.round(Number(stopsIn.value) || 6)));
      say.textContent = curve.length < wanted
        ? `测得 ${curve.length} 个色阶（要求 ${wanted}）——这片区域的明暗只有这么多档。最暗一档作底色，其余各一层。`
        : `${curve.length} 个色阶（亮度 → 实测颜色）：最暗一档作底色，其余各一层。`;
    } catch (e) {
      reading = null;
      say.textContent = e instanceof Error ? e.message : String(e);
    }
  };
  for (const el of [stopsIn, blurIn, regionSel]) el.addEventListener('change', () => void refresh());
  void refresh();

  const ok = dialog.querySelector('[data-act="ok"]') as HTMLButtonElement;
  ok.addEventListener('click', () => {
    if (!reading) {
      deps.toast('曲线还没测出来，等一下再确定', 3000);
      return;
    }
    ok.disabled = true;
    ok.textContent = '写入中…';
    void (async () => {
      const dir = doc.dir!;
      const { field, levels, stops, weight } = reading!;
      const title = nameIn.value.trim() || '色调';
      const base = shortId('tone');
      const curve = stops.map((s) => ({ level: s.level, color: s.color.map((v) => Math.round(v)) as [number, number, number] }));
      const regionAsk = regionSel.value;
      const [regionChannel, regionId] = regionAsk.startsWith('mask:') || regionAsk.startsWith('alpha:') ? regionAsk.split(':') : [];
      // the op's own arguments — what a re-run needs — and the curve it measured
      const recipe = (part: string): Layer['recipe'] => ({
        op: 'toneBands', part, by: 'owner', at: Date.now(),
        params: {
          source: sourceSel.value, id: base, name: title, bands: Math.max(2, Math.min(12, Math.round(Number(stopsIn.value) || 6))), levels,
          blur: Number(blurIn.value) || 0, ...(regionId ? { mask: { layer: regionId, channel: regionChannel } } : {}), clip: clip.checked, curve,
        },
      });
      const plane = (data: ArrayLike<number>): string => {
        const cv = document.createElement('canvas');
        cv.width = W;
        cv.height = H;
        const cx = cv.getContext('2d')!;
        const id = cx.createImageData(W, H);
        id.data.set(grayPlane(data, W, H));
        cx.putImageData(id, 0, 0);
        return cv.toDataURL('image/png');
      };
      const region = new Float32Array(W * H).fill(1);
      if (weight) region.set(weight);
      const made: Layer[] = [];
      const files: Array<[string, string]> = [];
      const add = (id: string, name: string, color: [number, number, number], maskDataUrl: string, clipTo: string | undefined, part: string): void => {
        const rel = `images/${id}.mask.png`;
        files.push([rel, maskDataUrl]);
        made.push({
          id, name, kind: 'solid', solid: { color },
          mask: { file: rel, enabled: true, linked: true },
          ...(clipTo ? { clipTo } : {}),
          recipe: recipe(part),
        } as Layer);
      };
      add(base, `${title}·底色`, curve[0].color, plane(region), undefined, 'base');
      for (let k = 1; k < stops.length; k++) {
        add(`${base}-t${k}`, `${title}·色阶${Math.round(stops[k].level)}`, curve[k].color, plane(rampMask(field, stops[k - 1].level, stops[k].level)), clip.checked ? base : undefined, `tone ${k}`);
      }
      // the pictures land before the manifest names them
      for (const [rel, dataUrl] of files) {
        await doc.backendWriteImage(rel, dataUrl);
        doc.attachAsset(rel, dataUrl);
      }
      doc.withUndo('色调分带', (mm) => {
        allowSolids(mm);
        const at = mm.layers.findIndex((l) => l.id === sourceSel.value);
        mm.layers.splice(at < 0 ? mm.layers.length : at + 1, 0, ...structuredClone(made));
      });
      close();
      deps.toast(`已生成 ${made.length} 个纯色图层「${title}」`, 4000);
    })().catch((e: unknown) => {
      ok.disabled = false;
      ok.textContent = '确定';
      deps.toast(`色调分带失败：${e instanceof Error ? e.message : String(e)}`, 8000);
    });
  });
}
