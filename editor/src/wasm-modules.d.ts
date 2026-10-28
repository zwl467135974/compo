/** Ambient shims for the wasm decoder deep imports (the editor program keeps
 *  its own copy — the two tsc projects don't share src/wasm-modules.d.ts). */
declare module 'libraw-wasm/dist/libraw.js' {
  const factory: (opts: { locateFile?: (path: string, dir: string) => string }) => Promise<{
    LibRaw: new () => unknown;
  }>;
  export default factory;
}

declare module 'libheif-js/wasm-bundle' {
  const factory: () => Promise<{ HeifDecoder: new () => { decode(bytes: Uint8Array): unknown[] } }>;
  export default factory;
}

// vite asset import of the pdf.js worker (see pdf-import-ui.ts)
declare module 'pdfjs-dist/build/pdf.worker.min.mjs?url' {
  const src: string;
  export default src;
}
