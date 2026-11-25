/**
 * The compo_render job body, shared by the MCP handler's worker:
 * format dispatch + encode + write, and the render views (a rect at a
 * scale, a layer subset, a mask or alpha plane) that answer with pixels.
 * Runs inside a worker_threads Worker (plain-JS entry
 * src/render-worker-entry.mjs loads this graph through tsx's tsImport so
 * the cancel module stays a singleton across the graph).
 */
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { loadProject } from './loader.js';
import { renderProjectCanvas, renderProjectExr, renderProjectHdr } from './render.js';
import { imageReply, type ImageReply } from './image-reply.js';
import type { RenderView } from './render-view.js';

export interface RenderJobArgs {
  projectDir: string;
  out?: string;
  depth: 8 | 16;
  format: 'png' | 'exr' | 'hdr' | 'cmyk' | 'cmyk-jpeg' | 'pdf' | 'pdf-cmyk';
  quality: number;
  cmykProfile?: string;
  /** a crop at a scale, a layer subset, a mask or alpha plane (see render-view.ts) */
  view?: RenderView;
  /** return the rendered image as image content (≤ 1024 px a side);
   *  default true for a view, false otherwise */
  image?: boolean;
}

export interface RenderJobResult {
  /** the reply text (FAILED: … on error) */
  summary: string;
  image?: ImageReply;
}

/** a side limit on the image sent back over MCP — a view's file keeps its full resolution */
const VIEW_REPLY_MAX_SIDE = 1024;

/** Returns the reply (summary, and the image when asked), or throws CancelledError. */
export async function runRenderJob(args: RenderJobArgs): Promise<RenderJobResult> {
  const p = loadProject(args.projectDir);
  const name = p.root.split(/[\\/]/).pop() ?? 'render';
  if (args.view) {
    const { renderViewCanvas } = await import('./render-view.js');
    const v = await renderViewCanvas(p, args.view);
    const jpeg = args.out ? /\.jpe?g$/i.test(args.out) : false;
    const bytes = jpeg ? await v.canvas.encode('jpeg', args.quality) : v.canvas.toBuffer('image/png');
    const what = v.layers.length < p.manifest.layers.length ? ` of ${v.layers.length} layer(s)` : '';
    const chan = args.view.channel && args.view.channel !== 'composite' ? `, ${args.view.channel} of "${v.layers[0]}"` : '';
    let summary = `view ${v.canvas.width}×${v.canvas.height}px — rect [${v.rect.x}, ${v.rect.y}, ${v.rect.w}, ${v.rect.h}] × ${v.scale}${what}${chan} (${v.path}${v.backdrop !== 'none' ? `, over ${v.backdrop}` : ''})`;
    if (args.out) {
      const target = resolve(args.out);
      writeFileSync(target, bytes);
      summary = `${target} (${bytes.byteLength} bytes) — ${summary}`;
    }
    const image = args.image === false ? undefined : await imageReply(v.canvas, VIEW_REPLY_MAX_SIDE, { pngOnly: true });
    return image ? { summary, image } : { summary };
  }
  if (args.format === 'cmyk' || args.format === 'cmyk-jpeg' || args.format === 'pdf-cmyk') {
    const { renderProjectCmyk, renderProjectCmykJpeg, renderProjectPdfCmyk } = await import('./render.js');
    const { listCmykProfiles } = await import('./cmyk-node.js');
    const which = args.cmykProfile ?? listCmykProfiles()[0]?.name;
    if (!which) return { summary: 'FAILED: no CMYK profiles found on this machine (compo cmyk list shows what is installed)' };
    const { bytes, profile } = args.format === 'cmyk' ? await renderProjectCmyk(p, which)
      : args.format === 'cmyk-jpeg' ? await renderProjectCmykJpeg(p, which, args.quality)
      : await renderProjectPdfCmyk(p, which, args.quality);
    const suffix = args.format === 'cmyk' ? '-cmyk.tif' : args.format === 'cmyk-jpeg' ? '-cmyk.jpg' : '-cmyk.pdf';
    const target = args.out ? resolve(args.out) : resolve(p.root, '..', `${name}${suffix}`);
    writeFileSync(target, bytes);
    return { summary: `${target} (${bytes.byteLength} bytes, profile: ${profile})` };
  }
  if (args.format === 'pdf') {
    const { renderProjectPdf } = await import('./render.js');
    const target = args.out ? resolve(args.out) : resolve(p.root, '..', `${name}.pdf`);
    const bytes = await renderProjectPdf(p);
    writeFileSync(target, bytes);
    return { summary: `${target} (${bytes.byteLength} bytes)` };
  }
  const suffix = args.format === 'exr' ? '.exr' : args.format === 'hdr' ? '.hdr' : args.depth === 16 ? '-16.png' : '.png';
  const target = args.out ? resolve(args.out) : resolve(p.root, '..', `${name}${suffix}`);
  // the one render that is both the 8-bit PNG file and the returned image
  // (renderProjectPng is this same canvas encode)
  const shared = args.image === true && args.format === 'png' && args.depth === 8;
  const full = shared ? await renderProjectCanvas(p) : null;
  const bytes = args.format === 'exr' ? await renderProjectExr(p) : args.format === 'hdr' ? await renderProjectHdr(p)
    : shared ? await full!.encode('png') : await (await import('./render.js')).renderProjectPng(p, args.depth);
  writeFileSync(target, bytes);
  const summary = `${target} (${bytes.byteLength} bytes)`;
  const image = args.image === true ? await imageReply(full ?? await renderProjectCanvas(p)) : undefined;
  return image ? { summary, image } : { summary };
}
