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
 */
import type { Layer, LayerRecipe } from './types.js';

/** The batch that makes a layer again from its recipe: the op with its
 *  recorded parameters under a fresh id. What the recipe kept only as a
 *  record of what it measured (the tone curve, the palette's stops) is not
 *  an input and is left out; the op measures it again. */
export function rerunBatch(recipe: LayerRecipe, layerId: string): Array<Record<string, unknown>> {
  const params = structuredClone(recipe.params) as Record<string, unknown>;
  if (recipe.op === 'toneBands' || recipe.op === 'portraitTone') delete params.curve;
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
  return ['toneBands', 'fieldStrokes', 'portraitTone', 'portraitFeatures', 'portraitInk',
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
