/** The painted-portrait kernels' drawing surface on the Node side: Skia
 *  through `@napi-rs/canvas`. Node-only (the CLI and the MCP server); the
 *  editor hands the same kernels HTMLCanvasElement instead. */
import { createCanvas, Path2D } from '@napi-rs/canvas';
import type { PortraitPath, PortraitPlatform, PortraitSurface } from './paint/portrait-platform.js';

/** napi-rs and lib.dom type the same Canvas2D operations differently; the
 *  calls are identical at runtime (as in `compose.ts`). */
export const portraitPlatform: PortraitPlatform = {
  createCanvas: (width, height) => createCanvas(width, height) as unknown as PortraitSurface,
  createPath: () => new Path2D() as unknown as PortraitPath,
};
