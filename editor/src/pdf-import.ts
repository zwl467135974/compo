/**
 * PDF import — every page its own layer (a port of Compositor 1.5.4's PDF
 * import semantics). Rendering goes through pdf.js; the canvas factory and
 * the pdfjs module handle are INJECTED so the browser (DOM canvas, modern
 * build + worker) and Node tests (napi canvas, legacy build) share one core.
 * Pages rasterize at 300 DPI (points ×300/72), clamped to `maxPixels` a page.
 */

/** 300/72 render scale for a page, clamped so the raster stays within
 *  `maxPixels` (an A4 lands at 2481×3508 ≈ 8.7 MP). A poster-sized page
 *  clamps BELOW 72 dpi — the pixel budget wins over print density, as it
 *  must (36 MP at scale 1 would pin memory), but never under 0.05. */
export function pdfRenderScale(pageW: number, pageH: number, maxPixels = 12e6): number {
  const target = 300 / 72;
  const px = pageW * target * pageH * target;
  if (px <= maxPixels) return target;
  return Math.max(0.05, Math.sqrt(maxPixels / (pageW * pageH)));
}

export interface PdfPageRaster {
  dataUrl: string;
  width: number;
  height: number;
}

/** The pdfjs surface renderPdfPages needs — both canvas runtimes satisfy it. */
export interface PdfCanvas {
  width: number;
  height: number;
  getContext: (kind: '2d') => CanvasRenderingContext2D | { canvas: PdfCanvas } & Pick<CanvasRenderingContext2D, 'drawImage' | 'getImageData'>;
  toDataURL: (type: string) => string;
}

export type PdfjsModule = {
  getDocument: (opts: { data: Uint8Array }) => { promise: Promise<PdfjsDoc> };
};

interface PdfjsDoc {
  numPages: number;
  getPage: (n: number) => Promise<PdfjsPage>;
}

interface PdfjsPage {
  getViewport: (opts: { scale: number }) => { width: number; height: number };
  render: (opts: { canvasContext: unknown; viewport: unknown }) => { promise: Promise<void> };
}

/** Renders every page of `bytes` to a PNG dataUrl at 300 DPI (clamped). */
export async function renderPdfPages(
  bytes: Uint8Array,
  pdfjs: PdfjsModule,
  makeCanvas: (w: number, h: number) => PdfCanvas,
  maxPixels = 12e6,
): Promise<PdfPageRaster[]> {
  const doc = await pdfjs.getDocument({ data: bytes }).promise;
  const out: PdfPageRaster[] = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    const base = page.getViewport({ scale: 1 });
    const scale = pdfRenderScale(base.width, base.height, maxPixels);
    const vp = page.getViewport({ scale });
    const cv = makeCanvas(Math.ceil(vp.width), Math.ceil(vp.height));
    await page.render({ canvasContext: cv.getContext('2d'), viewport: vp }).promise;
    out.push({ dataUrl: cv.toDataURL('image/png'), width: cv.width, height: cv.height });
  }
  return out;
}
