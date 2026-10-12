/** Ambient shims for deep imports into the wasm decoder packages — we use the
 *  raw Emscripten factories directly (the typed main entries assume browser
 *  loaders/Workers that don't apply to the Node host). */
declare module 'libraw-wasm/dist/libraw.js' {
  const factory: (opts: { wasmBinary?: Buffer; locateFile?: (path: string, dir: string) => string }) => Promise<{
    LibRaw: new () => unknown;
  }>;
  export default factory;
}

declare module 'libheif-js/wasm-bundle' {
  const factory: () => Promise<{ HeifDecoder: new () => { decode(bytes: Uint8Array): unknown[] } }>;
  export default factory;
}
