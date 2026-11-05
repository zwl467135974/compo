/**
 * The compo_render job body, shared by the MCP handler's worker:
 * format dispatch + encode + write. Runs inside a worker_threads Worker
 * (plain-JS entry src/render-worker-entry.mjs loads this graph through
 * tsx's tsImport so the cancel module stays a singleton across the graph).
 */
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { loadProject } from './loader.js';
import { renderProjectPng, renderProjectExr, renderProjectHdr } from './render.js';

export interface RenderJobArgs {
  projectDir: string;
  out?: string;
  depth: 8 | 16;
  format: 'png' | 'exr' | 'hdr' | 'cmyk' | 'cmyk-jpeg' | 'pdf' | 'pdf-cmyk';
  quality: number;
  cmykProfile?: string;
}

/** Returns the reply summary (FAILED: … on error), or throws CancelledError. */
export async function runRenderJob(args: RenderJobArgs): Promise<string> {
  const p = loadProject(args.projectDir);
  const name = p.root.split(/[\\/]/).pop() ?? 'render';
  if (args.format === 'cmyk' || args.format === 'cmyk-jpeg' || args.format === 'pdf-cmyk') {
    const { renderProjectCmyk, renderProjectCmykJpeg, renderProjectPdfCmyk } = await import('./render.js');
    const { listCmykProfiles } = await import('./cmyk-node.js');
    const which = args.cmykProfile ?? listCmykProfiles()[0]?.name;
    if (!which) return 'FAILED: no CMYK profiles found on this machine (compo cmyk list shows what is installed)';
    const { bytes, profile } = args.format === 'cmyk' ? await renderProjectCmyk(p, which)
      : args.format === 'cmyk-jpeg' ? await renderProjectCmykJpeg(p, which, args.quality)
      : await renderProjectPdfCmyk(p, which, args.quality);
    const suffix = args.format === 'cmyk' ? '-cmyk.tif' : args.format === 'cmyk-jpeg' ? '-cmyk.jpg' : '-cmyk.pdf';
    const target = args.out ? resolve(args.out) : resolve(p.root, '..', `${name}${suffix}`);
    writeFileSync(target, bytes);
    return `${target} (${bytes.byteLength} bytes, profile: ${profile})`;
  }
  if (args.format === 'pdf') {
    const { renderProjectPdf } = await import('./render.js');
    const target = args.out ? resolve(args.out) : resolve(p.root, '..', `${name}.pdf`);
    const bytes = await renderProjectPdf(p);
    writeFileSync(target, bytes);
    return `${target} (${bytes.byteLength} bytes)`;
  }
  const suffix = args.format === 'exr' ? '.exr' : args.format === 'hdr' ? '.hdr' : args.depth === 16 ? '-16.png' : '.png';
  const target = args.out ? resolve(args.out) : resolve(p.root, '..', `${name}${suffix}`);
  const bytes = args.format === 'exr' ? await renderProjectExr(p) : args.format === 'hdr' ? await renderProjectHdr(p) : await renderProjectPng(p, args.depth);
  writeFileSync(target, bytes);
  return `${target} (${bytes.byteLength} bytes)`;
}
