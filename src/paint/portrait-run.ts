/**
 * A painted-portrait batch laid on a stack without the op channel's disk —
 * the editor's way (图层 › 手绘肖像…). The ops are exactly the ones
 * `paintedPortraitOps` laid out for the CLI and the MCP tool; each goes
 * through the same planner the op channel uses (`src/paint/portrait-plan.ts`),
 * and lands on the stack handed in: the editor's working copy of its
 * document, which it commits with one undo step once every file is written.
 * The pixels of every file the batch would write come back to the caller.
 *
 * What a later op reads of an earlier one's layers — a stroke layer's source
 * field, its region — is read back from what the batch made, as the op channel
 * reads it back from the project: the same bytes an opaque grey mask holds.
 * (A picture with a low alpha is kept here as the rasterizer's own bytes; the
 * op channel's file has them through a canvas's premultiplied store. Nothing
 * in a batch reads a made layer's colour under a low alpha — a region reads
 * its alpha, a field is opaque.)
 *
 * Strokes are baked through the paint engine, as the batch bakes them
 * (`bake: "native"`): the plan's own records replayed in one pass — the bytes
 * the op channel has the native engine write, here through the engine the
 * host hands in (its wasm shell in the editor). One ink on both surfaces. The
 * shared brush's bake (`bake: true`) and bare records are the op channel's to
 * lay, as is `faceParse` — the editor keeps a parse on the photo as an undo
 * step of its own, before the batch.
 *
 * Dual-target: the host reads pictures (Skia in a test, the document's own
 * decoded bitmaps in the editor), the platform draws (Skia, the browser's
 * canvas), the engine is the paint engine's wasm shell (read from bytes in a
 * test, warmed at boot in the editor).
 */
import type { Layer, Manifest } from '../types.js';
import type { Op } from '../ops.js';
import type { PortraitPlatform } from './portrait-platform.js';
import { fieldStrokeRecords, replayFieldStrokes, runFieldStrokes, type FieldStrokePlan, type StrokeEngineLike } from './field-strokes.js';
import { grayPlane } from './tone-bands.js';
import {
  checkFieldStrokePalette, fail, fieldStrokeLayer, layPortraitPlan, layerAt, planPortraitDetail, planPortraitFeatures, planPortraitGlaze, planPortraitInk, planPortraitTone,
  portraitPicture, recordedCurve, sourceLayer,
  type PortraitBy, type PortraitFile, type PortraitPlan, type PortraitPixels,
} from './portrait-plan.js';

/** the stack a batch is laid on: the editor's working copy of its document, or — in a test — a bare one */
export interface PortraitRunDoc {
  layers: Layer[];
  canvas: { width: number; height: number };
  version: Manifest['version'];
}

export interface PortraitRunHost {
  /** a layer's own picture at document size — what the op channel reads with Skia (`picture` in src/ops-portrait.ts) */
  picture(id: string, what: string): Promise<Uint8ClampedArray>;
  /** called before each op with the op about to run: the editor lets the page paint, and says where it is */
  step?(op: Op): Promise<void>;
  /** the paint engine the strokes are baked through — its wasm shell in the editor, the engine the op channel's native binary is */
  engine: StrokeEngineLike;
  /** said while a bake runs, every 256 strokes of it (a plan runs to tens of thousands): the editor lets the page paint */
  progress?(done: number, total: number): void;
}

/** the pixels of a file the runner hands back: a plane, a picture, or a bake's own bytes — strokes are baked before they leave the runner */
export type PortraitRunPixels = Exclude<PortraitPixels, { kind: 'strokes' }>;

export interface PortraitRunFile extends PortraitFile {
  pixels: PortraitRunPixels;
}

export interface PortraitRun {
  /** the files the batch writes, in the order the ops made them — written by the caller */
  files: PortraitRunFile[];
  notes: string[];
}

/** a file's pixels as the bytes of their file: a plane is opaque grey, a picture or a bake is itself */
export function portraitFileRgba(pixels: PortraitRunPixels, w: number, h: number): Uint8ClampedArray {
  return pixels.kind === 'plane' ? grayPlane(pixels.plane, w, h) : pixels.rgba;
}

const ABOUT: Record<string, string> = {
  portraitTone: '色调', portraitGlaze: '罩染', portraitFeatures: '五官', portraitInk: '线稿', portraitDetail: '眼睛细部', fieldStrokes: '笔触', updateLayer: '图层',
};

/** what the runner says of a stroke op that is not the batch's bake */
const NOT_THE_INK = ' — pass bake: "native", as the batch does (the shared brush\'s bake and bare records are the op channel\'s)';

/** the batch's ops, laid one by one. Nothing is written; the stack handed in is the result */
export async function runPortraitOps(ops: readonly Op[], doc: PortraitRunDoc, host: PortraitRunHost, platform: PortraitPlatform, by: PortraitBy): Promise<PortraitRun> {
  const W = doc.canvas.width, H = doc.canvas.height;
  const files: PortraitRunFile[] = [];
  const notes: string[] = [];
  /** what the batch has made so far, by file: a later op reads it as the op channel reads it back from the project */
  const made = new Map<string, PortraitRunPixels>();
  /** a plan through the paint engine: its records replayed over a transparent buffer — the bytes the op channel's `bake: "native"` writes */
  const bake = (plan: FieldStrokePlan): Promise<Uint8ClampedArray> => replayFieldStrokes(host.engine, plan, W, H, (done, total) => host.progress?.(done, total));
  const pictureOf = async (id: string, what: string): Promise<Uint8ClampedArray> => {
    const layer = sourceLayer(doc, id, what);
    const own = layer.imageFile !== undefined ? made.get(layer.imageFile) : undefined;
    return own ? portraitFileRgba(own, W, H) : host.picture(id, what);
  };
  /** the picture of an op's source, as its planner takes it */
  const picture = (op: { source: string }, what: string) => async (): Promise<ReturnType<typeof portraitPicture>> =>
    portraitPicture(doc, sourceLayer(doc, op.source, what), await pictureOf(op.source, what), what);
  const take = async (plan: PortraitPlan): Promise<void> => {
    const laid: PortraitRunFile[] = [];
    for (const f of plan.files) {
      laid.push(f.pixels.kind === 'strokes' ? { file: f.file, pixels: { kind: 'rgba', rgba: await bake(f.pixels.plan) } } : { file: f.file, pixels: f.pixels });
    }
    for (const f of laid) made.set(f.file, f.pixels);
    files.push(...laid);
    layPortraitPlan(doc.layers, plan);
    if (plan.version !== undefined && doc.version < plan.version) doc.version = plan.version;
    notes.push(...plan.notes);
  };

  for (const op of ops) {
    await host.step?.(op);
    switch (op.op) {
      case 'portraitTone':
        await take(await planPortraitTone(op, doc, by, picture(op, op.op)));
        break;
      case 'portraitGlaze':
        await take(await planPortraitGlaze(op, doc, by, picture(op, op.op)));
        break;
      case 'portraitFeatures':
        await take(await planPortraitFeatures(op, doc, by, platform, picture(op, op.op)));
        break;
      case 'portraitInk':
        await take(await planPortraitInk(op, doc, by, platform, async () => ({ pic: await picture(op, op.op)(), ink: await host.picture(op.ink, op.op) })));
        break;
      case 'portraitDetail': {
        // said before the eyes are measured: nothing is read for a bake this is not
        if (op.bake !== 'native') fail(op.op, 'the paint engine bakes the detail here' + NOT_THE_INK);
        const plan = await planPortraitDetail(op, doc, by, picture(op, op.op));
        // as the op channel lays an engine bake: the layer keeps the records the bake is the pixels of
        plan.layers[0]!.strokes = fieldStrokeRecords(plan.strokes).map((r) => ({ ...r, by }));
        if (doc.version < 13) doc.version = 13;
        await take(plan);
        break;
      }
      case 'fieldStrokes': {
        const what = op.op;
        // said first: nothing is looked up, read or planned for a bake this is not
        if (op.bake !== 'native') fail(what, 'the paint engine bakes strokes here' + NOT_THE_INK);
        const src = sourceLayer(doc, op.source, what);
        if (doc.layers.some((l) => l.id === op.id)) fail(what, `duplicate id "${op.id}"`);
        const rel = `images/${op.id}.png`;
        if (doc.layers.some((l) => l.imageFile === rel)) fail(what, `"${rel}" already belongs to a layer`);
        const source = await pictureOf(op.source, what);
        let region: Float32Array | null = null;
        if (op.mask) {
          // the region is a layer the batch made — its mask, or its own transparency — read back as the op channel's channel view renders it
          const masked = layerAt(doc, op.mask.layer, what);
          const file = op.mask.channel === 'alpha' ? masked.imageFile : masked.mask?.file;
          const own = file !== undefined ? made.get(file) : undefined;
          if (!own) fail(what, `the stroke region "${op.mask.layer}" has no ${op.mask.channel === 'alpha' ? 'pixels' : 'mask'} made by this batch — runPortraitOps reads back what the batch laid`);
          const px = portraitFileRgba(own, W, H);
          region = new Float32Array(W * H);
          for (let p = 0; p < region.length; p++) region[p] = px[p * 4 + (op.mask.channel === 'alpha' ? 3 : 0)] / 255;
        }
        const asked = op.palette ?? {};
        checkFieldStrokePalette(asked);
        const { plan, params } = runFieldStrokes({
          source, region, w: W, h: H,
          palette: op.palette && {
            ...(asked.curve !== undefined ? { stops: recordedCurve(doc.layers, asked.curve) } : {}),
            from: asked.from ? await pictureOf(asked.from, what) : undefined, bands: asked.bands, levels: asked.levels, colors: asked.colors, blur: asked.blur,
          },
          params: {
            radius: op.radius, spacing: op.spacing, length: op.length, width: op.width, opacity: op.opacity, hardness: op.hardness,
            step: op.step, minCoherence: op.minCoherence, erode: op.erode, taper: op.taper, jitter: op.jitter, shift: op.shift, seed: op.seed, toneBelow: op.toneBelow,
          },
        });
        if (plan.strokes.length === 0) {
          fail(what, `no stroke was planned — ${plan.seeds} seed${plan.seeds === 1 ? '' : 's'} fell inside the region and none found a direction to follow (lower minCoherence, or a larger radius)`);
        }
        const pixels: PortraitRunPixels = { kind: 'rgba', rgba: await bake(plan) };
        made.set(rel, pixels);
        files.push({ file: rel, pixels });
        doc.layers.splice(op.above != null ? doc.layers.findIndex((l) => l.id === op.above) + 1 : doc.layers.findIndex((l) => l.id === op.source) + 1, 0, fieldStrokeLayer(op, src, rel, { plan, params }, asked, params.seed, by));
        notes.push(`${op.id}: ${plan.strokes.length} strokes baked (native) from ${plan.seeds} seeds, ${plan.stops.length} palette stops ${plan.stops.map((s) => s.color.join(',')).join(' | ')}`);
        break;
      }
      case 'updateLayer': {
        // what a batch patches: a stroke layer's clip and opacity, the line art's visibility. The layer's
        // record is replaced, not touched in place — the stack may be the editor's, and its undo step is still to come
        const what = op.op;
        const i = doc.layers.findIndex((l) => l.id === op.id);
        if (i < 0) fail(what, `no layer "${op.id}"`);
        const patch = structuredClone(op.patch) as Record<string, unknown>;
        const next: Layer = { ...doc.layers[i] };
        const record = next as unknown as Record<string, unknown>;
        for (const key of Object.keys(patch)) {
          if (key !== 'clipTo' && key !== 'opacity' && key !== 'visible') fail(what, `a painted-portrait batch patches clipTo, opacity and visible — not "${key}"`);
          if (patch[key] === null) delete record[key];
          else record[key] = patch[key];
        }
        doc.layers[i] = next;
        break;
      }
      default:
        fail(op.op, op.op === 'faceParse'
          ? 'parse the photo before the batch — the editor keeps a parse as an undo step of its own; the op channel runs it in the batch'
          : 'not laid here — this is the op channel\'s (runPortraitOps lays what paintedPortraitOps lays out)');
    }
  }
  return { files, notes };
}

/** the word the editor says an op by (about: `host.step`) */
export const portraitOpLabel = (op: Op): string => ABOUT[op.op] ?? op.op;
