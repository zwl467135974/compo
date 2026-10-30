/** Aggregate registry for the generated manual pages. */
import { SELECTION_LAYERS } from './data-selection-layers.mjs';
import { TONE_RETOUCH } from './data-tone-retouch.mjs';
import { DRAW_FILTERS } from './data-draw-filters.mjs';
import { FILES_BATCH } from './data-files-batch.mjs';
import { RECIPES } from './data-recipes.mjs';
import { BASICS } from './data-basics.mjs';

export const PAGES = [...BASICS, ...SELECTION_LAYERS, ...TONE_RETOUCH, ...DRAW_FILTERS, ...FILES_BATCH];
export const TASKS = RECIPES;
