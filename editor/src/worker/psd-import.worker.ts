/**
 * PSD import worker — runs readPsd + convertPsd off the main thread so the
 * UI doesn't freeze for 10–15 s on large files. Uses OffscreenCanvas for
 * ag-psd; layer canvases are collected as placeholders during convert, then
 * drained in a small parallel pool.
 *
 * The layer-id remap (fresh ids for the target document) also lives here so
 * every asset knows its final project-relative path. Cancellation is
 * terminate-based from the main side: the manifest is never pushed, so
 * whatever the main thread already received stays unreferenced.
 */
type Launch = {
  name: string;
  bytes: Uint8Array;
  ext: string;
};

self.onmessage = async (e: MessageEvent<Launch>) => {
  try {
    const [{ initializeCanvas, readPsd }, { convertPsd, parsePsdFlattened, parsePsb, remapTextCoverageForLayer }, { rasterizeShapePixels }] =
      await Promise.all([
        import('ag-psd'),
        import('../psd-proxy.js'),
        import('../tools2d.js'),
      ]);

    initializeCanvas((w: number, h: number) => new OffscreenCanvas(w, h) as never);

    const { name, bytes, ext } = e.data;
    const stage = (s: string): void => {
      self.postMessage({ type: 'stage', stage: s });
    };

    stage('parse');
    const psd =
      ext === 'psb'
        ? parsePsb(bytes, (w: number, h: number) => new OffscreenCanvas(w, h) as never)
        : readPsd(bytes.buffer as ArrayBuffer, {
            skipLayerImageData: false,
            skipThumbnail: true,
            skipCompositeImageData: true,
            skipLinkedFilesData: false,
          });

    const newId = (): string =>
      (crypto.randomUUID instanceof Function ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`).slice(0, 8);

    /** streamed key → final project-relative path */
    const relOf = new Map<string, string>();
    const groupId = newId();
    const anchorId = newId();
    relOf.set('anchor', `images/${anchorId}.png`);

    /** Pixels cross to the main thread as a transferred ImageData buffer —
     *  a zero-copy move of what ag-psd already decoded during parse. Every
     *  ImageBitmap form born here proved unstable: transferToImageBitmap()
     *  and even createImageBitmap(OffscreenCanvas) render blank on every
     *  draw after the first once their canvas is gone (measured on the 641
     *  MB popup: first compose correct, every later flatten black) — only
     *  the main thread's own createImageBitmap owns its pixels for good.
     *  PNG encoding for the disk files is NOT on this path at all: the main
     *  thread renders first and encodes in the background afterwards. */
    const emit = async (key: string, cv: OffscreenCanvas): Promise<void> => {
      const w = cv.width;
      const h = cv.height;
      const ctx = cv.getContext('2d') as OffscreenCanvasRenderingContext2D;
      const id = ctx.getImageData(0, 0, w, h);
      cv.width = 0;
      const rgba = new Uint8ClampedArray(id.data);
      self.postMessage({ type: 'asset', rel: relOf.get(key), width: w, height: h, rgba }, { transfer: [rgba.buffer] });
    };

    // Flattened file (no layer section) — return the composite image (one
    // PNG; the main thread's own import path writes and installs it)
    if (!(psd as { children?: unknown[] }).children?.length) {
      const src = ext === 'psb' ? psd : parsePsdFlattened(bytes.buffer as ArrayBuffer);
      const cv = (src as { canvas?: OffscreenCanvas | null }).canvas;
      if (!cv) throw new Error(`${name}: 文件里既没有图层也没有合成图，无法导入`);
      stage('encode');
      const blob = await cv.convertToBlob({ type: 'image/png' });
      cv.width = 0;
      const png = new Uint8Array(await blob.arrayBuffer());
      self.postMessage({ type: 'flatten', bytes: png }, { transfer: [png.buffer] });
      return;
    }

    // Anchor composite (what Photoshop shows on open)
    stage('anchor');
    const anchor =
      ext === 'psb'
        ? parsePsb(bytes, (w: number, h: number) => new OffscreenCanvas(w, h) as never, { flattenOnly: true })
        : parsePsdFlattened(bytes.buffer as ArrayBuffer);
    const anchorCv = (anchor as { canvas?: OffscreenCanvas | null }).canvas;
    const hasAnchor = !!anchorCv;
    if (anchorCv) await emit('anchor', anchorCv);

    // convertPsd — async with yields, but callbacks store placeholder keys
    stage('convert');
    let placeholderCounter = 0;
    const canvasMap = new Map<string, OffscreenCanvas>();
    const placeholder = (cv: OffscreenCanvas): string => {
      const key = `p${placeholderCounter++}`;
      canvasMap.set(key, cv);
      return `__CANVAS__${key}`;
    };

    const { manifest, layerAssets, report } = await convertPsd(
      psd,
      name,
      (layer) => {
        const cv = layer.canvas as OffscreenCanvas | undefined;
        if (!cv) return null;
        remapTextCoverageForLayer(layer as { text?: unknown; effects?: unknown }, cv as unknown as HTMLCanvasElement);
        const maskCanvas = (layer as unknown as { mask?: { canvas?: OffscreenCanvas } }).mask?.canvas;
        const out = {
          dataUrl: placeholder(cv),
          width: cv.width,
          height: cv.height,
          maskDataUrl: maskCanvas ? placeholder(maskCanvas) : undefined,
        };
        layer.canvas = undefined;
        if (maskCanvas) (layer as unknown as { mask?: { canvas?: OffscreenCanvas } }).mask = undefined;
        return out;
      },
      (shape, w, h) => {
        const cv = new OffscreenCanvas(w, h);
        const ctx = cv.getContext('2d')!;
        const data = new Uint8ClampedArray(w * h * 4);
        rasterizeShapePixels(data, w, h, shape);
        ctx.putImageData(new ImageData(data, w, h), 0, 0);
        return placeholder(cv);
      },
      (layer) => {
        const maskCanvas = (layer as unknown as { mask?: { canvas?: OffscreenCanvas } }).mask?.canvas;
        return maskCanvas ? placeholder(maskCanvas) : null;
      },
      (rgba, w, h) => {
        const cv = new OffscreenCanvas(w, h);
        const ctx = cv.getContext('2d')!;
        ctx.putImageData(new ImageData(new Uint8ClampedArray(rgba), w, h), 0, 0);
        return placeholder(cv);
      },
      bytes,
    );

    // fresh ids for the target document (the import lands inside an existing
    // document whose layer ids must not collide) — done HERE so each asset
    // knows its final project-relative path before it is written to disk
    const idMap = new Map<string, string>();
    for (const layer of manifest.layers) {
      const nid = newId();
      idMap.set(layer.id, nid);
    }
    for (const layer of manifest.layers) {
      layer.id = idMap.get(layer.id)!;
      if (layer.parentId) layer.parentId = idMap.get(layer.parentId);
      if (layer.clipTo) layer.clipTo = idMap.get(layer.clipTo); // else dangling after remap
      if (layer.imageFile) layer.imageFile = `images/${layer.id}.png`;
      if (layer.mask) layer.mask = { ...layer.mask, file: `images/${layer.id}.mask.png` };
    }
    for (const asset of layerAssets) {
      const nid = idMap.get(asset.id);
      if (asset.dataUrl?.startsWith('__CANVAS__') && nid) relOf.set(asset.dataUrl.slice(10), `images/${nid}.png`);
      if (asset.maskDataUrl?.startsWith('__CANVAS__') && nid) relOf.set(asset.maskDataUrl.slice(10), `images/${nid}.mask.png`);
    }

    // Encode the collected canvases with a few encoders in flight —
    // convertToBlob runs off-thread, so a small pool overlaps the PNG encode
    // of one canvas with the write of the previous one instead of paying
    // them serially.
    stage('encode');
    const keys = [...canvasMap.keys()];
    let done = 0;
    let next = 0;
    const encodeLoop = async (): Promise<void> => {
      while (next < keys.length) {
        const key = keys[next++];
        await emit(key, canvasMap.get(key)!);
        done++;
        if (done % 8 === 0 || done === keys.length) {
          self.postMessage({ type: 'progress', done, total: keys.length });
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(4, keys.length) }, encodeLoop));

    self.postMessage({ type: 'done', manifest, report, groupId, anchorId, hasAnchor });
  } catch (err) {
    self.postMessage({ type: 'error', message: (err as Error).message, stack: (err as Error).stack });
  }
};
