/**
 * timelapse — P3.5 (paint-direction): strokes-as-data 延时摄影.
 *
 * Walks a paint layer's stroke records and renders the composite after
 * each one; the frames encode through the GIF/APNG writers. The records
 * replay through the SAME v2 core every stroke was written with
 * (addStrokes' materialization → paint_v2::stroke_v2_execute), so the
 * video shows exactly the marks that produced the final pixels — no
 * screen recording, the document itself is the timeline.
 *
 * The source project is never mutated: the walk runs on a temp copy.
 */
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, copyFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { applyOps } from './ops.js';
import { loadProject } from './loader.js';
import { renderProjectPng } from './render.js';

export interface TimelapseOpts {
  /** frames per second (default 8 — the sketching pace) */
  fps?: number;
  /** GIF loop count (default 0 = loop forever) */
  loop?: number;
  /** encode APNG instead of GIF (full alpha, bigger) */
  apng?: boolean;
  /** render every k-th state (default 1 = every stroke) */
  stride?: number;
}

export async function renderTimelapse(
  dir: string,
  layerId: string,
  opts: TimelapseOpts = {},
): Promise<{ bytes: Buffer; frames: number }> {
  const p = loadProject(dir);
  const layer = p.manifest.layers.find((l) => l.id === layerId);
  if (!layer) throw new Error(`timelapse: no layer "${layerId}"`);
  const records = (layer.strokes ?? []) as Array<Record<string, unknown>>;
  if (!records.length) throw new Error(`timelapse: layer "${layerId}" carries no strokes (strokePath record: true / addStrokes first)`);
  const fps = opts.fps ?? 8;
  const stride = Math.max(1, opts.stride ?? 1);
  const delayMs = Math.max(20, Math.round(1000 / fps));
  // the walk runs on a temp copy — the source project is never mutated
  const walk = mkdtempSync(resolve(tmpdir(), 'compo-timelapse-'));
  try {
    mkdirSync(join(walk, 'images'), { recursive: true });
    writeFileSync(join(walk, 'manifest.json'), readFileSync(join(dir, 'manifest.json')));
    for (const l of p.manifest.layers) {
      if (l.kind === 'image' && l.imageFile) copyFileSync(resolve(dir, l.imageFile), join(walk, l.imageFile));
    }
    const { encodeGif } = await import('./gif.js');
    const { encodeApng } = await import('./apng.js');
    const frames: Array<{ rgba: Uint8ClampedArray; delayMs: number }> = [];
    for (let k = 1; k <= records.length; k += stride) {
      // setStrokes is full-replace: blank + replay records 1..k in one call
      await applyOps(walk, [{ op: 'setStrokes', id: layerId, strokes: records.slice(0, k) }] as never);
      const png = await renderProjectPng(loadProject(walk));
      const img = await loadImage(png);
      const cv = createCanvas(img.width, img.height);
      cv.getContext('2d').drawImage(img, 0, 0);
      frames.push({ rgba: new Uint8ClampedArray(cv.getContext('2d').getImageData(0, 0, img.width, img.height).data), delayMs });
    }
    if (!frames.length) throw new Error('timelapse: no frames rendered');
    const bytes = opts.apng
      ? Buffer.from(await import('./apng.js').then((m) => m.encodeApng(p.manifest.canvas.width, p.manifest.canvas.height, frames, { loopCount: opts.loop ?? 0 })))
      : Buffer.from(await import('./gif.js').then((m) => m.encodeGif(p.manifest.canvas.width, p.manifest.canvas.height, frames, { loopCount: opts.loop ?? 0 })));
    return { bytes, frames: frames.length };
  } finally {
    rmSync(walk, { recursive: true, force: true });
  }
}
