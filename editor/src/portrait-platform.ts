/**
 * The painted-portrait kernels' drawing surface in the editor: the browser's
 * canvas. `src/paint/portrait-platform.ts` is the structural interface the
 * kernels draw through; the CLI and the MCP server hand them Skia
 * (`src/portrait-node.ts`), the editor hands them HTMLCanvasElement — the
 * same calls, the same picture.
 */
import type { PortraitPath, PortraitPlatform, PortraitSurface } from '../../src/paint/portrait-platform.js';

/** napi-rs and lib.dom type the same Canvas2D operations differently; the
 *  calls are identical at runtime (as in `compose.ts`). */
export const portraitPlatform: PortraitPlatform = {
  createCanvas: (width: number, height: number): PortraitSurface => {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    return canvas as unknown as PortraitSurface;
  },
  createPath: (): PortraitPath => new Path2D() as unknown as PortraitPath,
};
