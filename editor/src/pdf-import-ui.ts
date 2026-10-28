/**
 * Browser-side pdfjs loader — the modern build with its worker as a Vite
 * asset (bundled into the app like the onnx wasm; no runtime download). If
 * the worker can't load, pdf.js falls back to rendering on the main thread.
 */
import type { PdfjsModule } from './pdf-import.js';

let cached: Promise<PdfjsModule> | null = null;

export async function loadPdfjs(): Promise<PdfjsModule> {
  if (!cached) {
    cached = (async () => {
      const pdfjs = await import('pdfjs-dist');
      try {
        // vite turns this into a bundled asset URL
        const workerMod = await import('pdfjs-dist/build/pdf.worker.min.mjs?url');
        (pdfjs as unknown as { GlobalWorkerOptions: { workerSrc: string } }).GlobalWorkerOptions.workerSrc
          = (workerMod as unknown as { default: string }).default;
      } catch { /* no worker → pdf.js renders on the main thread */ }
      return pdfjs as unknown as PdfjsModule;
    })();
  }
  return cached;
}
