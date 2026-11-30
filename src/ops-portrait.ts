/**
 * The painted-portrait ops (the iteration list's §5) on the op channel: the
 * picture is read with Skia, the plan's files are written as PNGs under the
 * project, and its layers are laid in the manifest.
 *
 * What each op makes — the checks before any kernel, the kernels, the layers
 * and their recipes — is `src/paint/portrait-plan.ts`, which the editor's
 * 图层 › 手绘肖像… lays through the document model as well: one decision, two
 * surfaces, the same stack. (`portraitDetail` is laid by `applyOne` in ops.ts,
 * as `fieldStrokes` is: its strokes go through the shared brush, or stay on
 * the layer as records for the paint engine.)
 *
 * Every layer these ops make carries its recipe (3.10), so it can be made
 * again. What they read is other layers — never a layer they write — so a
 * re-run from the project as it is gives the same pixels.
 */
import { existsSync, mkdirSync } from 'node:fs';
import { writeProjectFile } from './hygiene-node.js';
import { dirname, resolve } from 'node:path';
import { createCanvas } from '@napi-rs/canvas';
import type { Layer, Manifest } from './types.js';
import type { FieldStrokePlan } from './paint/field-strokes.js';
import { renderSubset } from './render-view.js';
import { grayPlane } from './paint/tone-bands.js';
import { portraitPlatform } from './portrait-node.js';
import {
  fail, layPortraitPlan, planPortraitDetail as planDetail, planPortraitFeatures, planPortraitGlaze, planPortraitInk, planPortraitTone,
  portraitPicture, sourceLayer,
  type PortraitDetailOp, type PortraitFeaturesOp, type PortraitGlazeOp, type PortraitInkOp, type PortraitOpName, type PortraitPicture, type PortraitPlan, type PortraitPixels, type PortraitToneOp,
} from './paint/portrait-plan.js';

export type { PortraitDetailOp, PortraitFeaturesOp, PortraitGlazeOp, PortraitInkOp, PortraitOpName, PortraitToneOp };
export { PORTRAIT_OPS, detailParams } from './paint/portrait-plan.js';

/** the picture a portrait op reads: the layer alone, at document size */
async function picture(m: Manifest, root: string, id: string, what: string): Promise<Uint8ClampedArray> {
  const shot = await renderSubset({ root, manifest: m }, [id]);
  const { width, height } = shot.canvas;
  if (width !== m.canvas.width || height !== m.canvas.height) fail(what, `layer "${id}" renders at ${width}×${height}, the document is ${m.canvas.width}×${m.canvas.height} — the portrait ops read a picture that sits untransformed at document size`);
  return shot.canvas.getContext('2d').getImageData(0, 0, width, height).data;
}

/** the source layer's picture as the planners take it: its pixels and its parse */
const reader = (m: Manifest, root: string, source: string, what: string) => async (): Promise<PortraitPicture> =>
  portraitPicture(m, sourceLayer(m, source, what), await picture(m, root, source, what), what);

/** a picture as a PNG file under the project */
function writeRgba(root: string, rel: string, rgba: Uint8ClampedArray, w: number, h: number): void {
  const cv = createCanvas(w, h);
  const cx = cv.getContext('2d');
  const id = cx.createImageData(w, h);
  id.data.set(rgba);
  cx.putImageData(id, 0, 0);
  mkdirSync(dirname(resolve(root, rel)), { recursive: true });
  writeProjectFile(root, rel, cv.toBuffer('image/png'));
}

/** No file an op is about to write may lie in the project already: a file
 *  written before the batch validated would not come back with a rejected
 *  batch. (That it belongs to no layer, the plan has checked.) */
function claimOnDisk(m: Manifest, root: string, files: string[], what: string): void {
  const used = files.find((f) => m.layers.some((l) => l.imageFile === f || l.mask?.file === f));
  if (used !== undefined) fail(what, `"${used}" already belongs to a layer (pass another id)`);
  const present = files.find((f) => existsSync(resolve(root, f)));
  if (present !== undefined) fail(what, `"${present}" already exists in the project (pass another id)`);
}

/** a plan's pixels as the bytes of their file: a plane is opaque grey, a picture is itself. Strokes are not written
 *  from here — the op channel lays them itself (`bake`, or the records) */
function rgbaOf(pixels: PortraitPixels, w: number, h: number, what: string): Uint8ClampedArray {
  if (pixels.kind === 'plane') return grayPlane(pixels.plane, w, h);
  if (pixels.kind === 'rgba') return pixels.rgba;
  return fail(what, 'strokes are not written from a plan — lay them as `fieldStrokes` is laid');
}

const log = (what: string, lines: string[]): void => { for (const line of lines) console.error(`${what} ${line}`); };

/** a plan's files written, its layers laid where it says, the format version raised to what they need */
function writePortraitPlan(m: Manifest, root: string, plan: PortraitPlan, what: string): void {
  const W = m.canvas.width, H = m.canvas.height;
  claimOnDisk(m, root, plan.files.map((f) => f.file), what);
  for (const f of plan.files) writeRgba(root, f.file, rgbaOf(f.pixels, W, H, what), W, H);
  layPortraitPlan(m.layers, plan);
  if (plan.version !== undefined && m.version < plan.version) m.version = plan.version;
  log(what, plan.notes);
}

export async function applyPortraitTone(m: Manifest, root: string, op: PortraitToneOp): Promise<void> {
  const what = 'portraitTone';
  writePortraitPlan(m, root, await planPortraitTone(op, m, 'agent', reader(m, root, op.source, what)), what);
}

export async function applyPortraitGlaze(m: Manifest, root: string, op: PortraitGlazeOp): Promise<void> {
  const what = 'portraitGlaze';
  writePortraitPlan(m, root, await planPortraitGlaze(op, m, 'agent', reader(m, root, op.source, what)), what);
}

export async function applyPortraitFeatures(m: Manifest, root: string, op: PortraitFeaturesOp): Promise<void> {
  const what = 'portraitFeatures';
  writePortraitPlan(m, root, await planPortraitFeatures(op, m, 'agent', portraitPlatform, reader(m, root, op.source, what)), what);
}

export async function applyPortraitInk(m: Manifest, root: string, op: PortraitInkOp): Promise<void> {
  const what = 'portraitInk';
  const plan = await planPortraitInk(op, m, 'agent', portraitPlatform, async () => ({ pic: await reader(m, root, op.source, what)(), ink: await picture(m, root, op.ink, what) }));
  writePortraitPlan(m, root, plan, what);
}

/** The eyes' detail planned: the layer to make, its strokes as a plan, and
 *  the notes. The op channel lays it — it owns the paint engine's replay of
 *  the records and the shared brush's bake (as for `fieldStrokes`). Nothing is
 *  written here but what the claims hold. */
export async function planPortraitDetail(m: Manifest, root: string, op: PortraitDetailOp): Promise<{ layer: Layer; plan: FieldStrokePlan; notes: string[]; bake: 'ts' | 'native' | null }> {
  const what = 'portraitDetail';
  const plan = await planDetail(op, m, 'agent', async () => {
    // the file is claimed before the picture is read, as this op always did
    claimOnDisk(m, root, [`images/${op.id}.png`], what);
    return reader(m, root, op.source, what)();
  });
  return { layer: plan.layers[0]!, plan: plan.strokes, notes: plan.notes.slice(1), bake: plan.bake };
}
