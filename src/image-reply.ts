/**
 * Images sent back to an agent: a canvas downscaled to a side limit, as the
 * bytes an MCP image content block carries. JPEG when nothing shows through
 * (a tenth of the bytes), PNG when anything does — and PNG always when the
 * pixels themselves are the subject (a zoomed view, a mask).
 */
import { createCanvas, type Canvas } from '@napi-rs/canvas';

export interface ImageReply { width: number; height: number; mimeType: string; data: string }

export function hasTransparency(canvas: Canvas): boolean {
  const d = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
  for (let i = 3; i < d.length; i += 4) if (d[i] !== 255) return true;
  return false;
}

/** The canvas at ≤ maxSide a side. A smooth downscale goes in halving steps
 *  — one bilinear jump over more than 2× skips pixels — and the last step
 *  lands on the exact size. Unsmoothed, it is a plain resample (nearest
 *  when growing): pixels stay pixels. */
export function rescale(src: Canvas, width: number, height: number, smooth: boolean): Canvas {
  const w = Math.max(1, Math.round(width));
  const h = Math.max(1, Math.round(height));
  let cur = src;
  if (smooth) {
    while (cur.width / 2 >= w && cur.height / 2 >= h) {
      const half = createCanvas(Math.max(1, Math.floor(cur.width / 2)), Math.max(1, Math.floor(cur.height / 2)));
      const hx = half.getContext('2d');
      hx.imageSmoothingEnabled = true;
      hx.drawImage(cur, 0, 0, half.width, half.height);
      cur = half;
    }
  }
  if (cur === src && w === src.width && h === src.height) return src;
  const out = createCanvas(w, h);
  const ox = out.getContext('2d');
  ox.imageSmoothingEnabled = smooth;
  ox.drawImage(cur, 0, 0, w, h);
  return out;
}

export async function imageReply(canvas: Canvas, maxSide = 1024, opts: { pngOnly?: boolean; quality?: number } = {}): Promise<ImageReply> {
  const s = Math.min(1, maxSide / Math.max(canvas.width, canvas.height));
  const small = rescale(canvas, canvas.width * s, canvas.height * s, true);
  const png = opts.pngOnly === true || hasTransparency(small);
  const bytes = png ? small.toBuffer('image/png') : await small.encode('jpeg', opts.quality ?? 88);
  return { width: small.width, height: small.height, mimeType: png ? 'image/png' : 'image/jpeg', data: Buffer.from(bytes).toString('base64') };
}
