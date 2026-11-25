/**
 * The worker's single TS entry — one tsImport call from
 * render-worker-entry.mjs loads THIS module, whose graph shares one
 * src/cancel.ts instance (a second tsImport would fork the singleton).
 */
export { runRenderJob, type RenderJobArgs, type RenderJobResult } from './render-job.js';
export { setCancelCheck, CancelledError } from './cancel.js';
