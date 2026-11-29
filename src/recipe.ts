/**
 * A layer's recipe, read back (the iteration list's 3.10): what made a layer
 * — the op, its parameters as they were resolved, the seed, who ran it —
 * turned into the op batch that makes it again. `toneBands`, `fieldStrokes`,
 * the portrait ops and the editor's dialogs write a recipe by hand; every
 * other op that makes
 * a layer's pixels from its parameters (`BAKING_OPS` in ops.ts) is stamped
 * with the op as it was given.
 *
 * Re-running is exact for an op that reads other layers or files. For an op
 * that transforms a layer's own pixels the recipe names the transform and its
 * parameters; the input is the project's earlier state, so the batch goes to
 * a NEW layer id — applying it to the layer itself would transform the
 * transformed pixels.
 *
 * A raster transform (the six in `src/raster-transforms.ts`: the op reads the
 * layer's own raster and writes that same layer) also records what it read —
 * `recipe.input`, the file by its stamp and the placement as it was — and
 * that is what lets the editor's 配方… re-run it in place: over a file that
 * still answers to the stamp, with the parameters as edited there.
 */
import { MISSING_STAMP, sameStamp, SNAPSHOT_DIR, stampOf, type SnapshotRecord } from './hygiene.js';
import { isRasterTransform } from './raster-transforms.js';
import type { Layer, LayerRecipe, RecipeInput } from './types.js';

/** True for a recipe the editor re-runs in place: a raster transform's. */
export function rerunInPlace(recipe: LayerRecipe): boolean {
  return isRasterTransform(recipe.op);
}

/** Where the pixels a raster transform read still are, or null when nothing
 *  holds them. The op channel leaves the file it read where it was when it
 *  wrote a new one (warp, the two content-aware ops), so the file itself
 *  answers first. An op that rewrote its file (cleanMatte, puppetWarp,
 *  applyLensProfile) left the old bytes only with a snapshot that holds that
 *  very state — a copy it kept before the first write after it, when the file
 *  still had the stamp the snapshot recorded. A file counts by the stamp the
 *  recipe recorded and nothing else. */
export function findRecipeInput(
  input: RecipeInput,
  stats: Record<string, { size: number; mtimeMs: number }>,
  snapshots: SnapshotRecord[],
): { rel: string; snapshot: SnapshotRecord | null } | null {
  if (input.stamp === MISSING_STAMP) return null;
  const onDisk = stats[input.file];
  if (onDisk && sameStamp(stampOf(onDisk), input.stamp)) return { rel: input.file, snapshot: null };
  for (const s of [...snapshots].sort((a, b) => b.at - a.at)) {
    const had = s.files[input.file];
    if (had !== undefined && sameStamp(had, input.stamp) && s.kept.includes(input.file) && !s.lost.includes(input.file)) {
      return { rel: `${SNAPSHOT_DIR}/${s.id}/files/${input.file}`, snapshot: s };
    }
  }
  return null;
}

/** The batch that makes a layer again from its recipe: the op with its
 *  recorded parameters under a fresh id. What the recipe kept only as a
 *  record of what it measured (the tone curve, the palette's stops) is not
 *  an input and is left out; the op measures it again. */
export function rerunBatch(recipe: LayerRecipe, layerId: string): Array<Record<string, unknown>> {
  const params = structuredClone(recipe.params) as Record<string, unknown>;
  if (recipe.op === 'toneBands' || recipe.op === 'portraitTone') delete params.curve;
  if (recipe.op === 'portraitGlaze') delete params.ratios;
  if (recipe.op === 'portraitDetail') delete params.measured;
  if (recipe.op === 'fieldStrokes') {
    const palette = params.palette as Record<string, unknown> | undefined;
    if (palette && typeof palette === 'object') delete palette.stops;
  }
  delete params.force;
  // the seed sits on the recipe, not in its parameters: without it here the
  // op would run again with its default, and plan something else
  if (recipe.seed !== undefined) params.seed = recipe.seed;
  return [{ op: recipe.op, ...params, id: `${layerId}-again` }];
}

/** True when re-running the recipe needs nothing but the project as it is:
 *  the op reads other layers or files and writes the layer. */
export function rerunIsExact(recipe: LayerRecipe): boolean {
  return ['toneBands', 'fieldStrokes', 'portraitTone', 'portraitGlaze', 'portraitFeatures', 'portraitInk', 'portraitDetail',
    'replaceImage', 'applyImage', 'calculations', 'faceRender', 'faceOutline'].includes(recipe.op);
}

/** The editor dialog that writes this recipe, when there is one: it can open
 *  again set from the recipe. A palette given as colours has no form in the
 *  stroke dialog, which measures one. */
export function reopenable(recipe: LayerRecipe): 'fieldStrokes' | 'toneBands' | null {
  if (recipe.op === 'fieldStrokes') {
    const palette = recipe.params.palette as { colors?: unknown; curve?: unknown } | undefined;
    return palette?.colors || palette?.curve ? null : 'fieldStrokes';
  }
  return recipe.op === 'toneBands' ? 'toneBands' : null;
}

/** The recipe as `compo recipe` and `compo_recipe` answer: the record, the
 *  batch, and what a re-run of it means for this op. */
export function recipeOf(layer: Layer): Record<string, unknown> | null {
  const recipe = layer.recipe;
  if (!recipe) return null;
  return {
    id: layer.id,
    name: layer.name,
    recipe,
    rerun: rerunBatch(recipe, layer.id),
    rerunIsExact: rerunIsExact(recipe),
    note: rerunIsExact(recipe)
      ? 'rerun reads what it needs from the project as it is: apply it as given (under the new id)'
      : 'rerun transforms the layer\'s own pixels with the recorded parameters: its input is the project\'s earlier state. Apply it to a copy of the layer as it was then, or take the parameters to a new source',
  };
}
