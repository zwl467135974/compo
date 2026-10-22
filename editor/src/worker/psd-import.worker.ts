/**
 * PSD import worker — runs readPsd + convertPsd off the main thread so the
 * UI doesn't freeze for 10–15 s on large files. Uses OffscreenCanvas for
 * ag-psd and placeholder data URLs that are batch-encoded to PNG after the
 * synchronous convertPsd walk finishes.
 */
self.onmessage = async (e: MessageEvent<{ name: string; bytes: Uint8Array; ext: string }>) => {
  try {
    const [{ initializeCanvas, readPsd }, { convertPsd, parsePsdFlattened, parsePsb, remapTextCoverageForLayer }, { rasterizeShapePixels }] =
      await Promise.all([
        import('ag-psd'),
        import('../psd-proxy.js'),
        import('../tools2d.js'),
      ]);

    initializeCanvas((w: number, h: number) => new OffscreenCanvas(w, h) as never);

    function bytesToBase64(bytes: Uint8Array): string {
      const chunks: string[] = [];
      for (let i = 0; i < bytes.length; i += 0x8000) {
        chunks.push(String.fromCharCode(...bytes.subarray(i, i + 0x8000)));
      }
      return btoa(chunks.join(''));
    }

    async function canvasToDataUrl(cv: OffscreenCanvas): Promise<string> {
      const blob = await cv.convertToBlob({ type: 'image/png' });
      const buf = await blob.arrayBuffer();
      return 'data:image/png;base64,' + bytesToBase64(new Uint8Array(buf));
    }

    const { name, bytes, ext } = e.data;
    const psd =
      ext === 'psb'
        ? parsePsb(bytes, (w: number, h: number) => new OffscreenCanvas(w, h) as never)
        : readPsd(bytes.buffer as ArrayBuffer, {
            skipLayerImageData: false,
            skipThumbnail: true,
            skipCompositeImageData: true,
            skipLinkedFilesData: false,
          });

    // Flattened file (no layer section) — return the composite image
    if (!(psd as { children?: unknown[] }).children?.length) {
      if (ext === 'psb') {
        const cv = (psd as { canvas?: OffscreenCanvas | null }).canvas;
        if (!cv) throw new Error(`${name}: 文件里既没有图层也没有合成图，无法导入`);
        const dataUrl = await canvasToDataUrl(cv);
        (psd as { canvas?: OffscreenCanvas | null }).canvas = undefined;
        cv.width = 0;
        self.postMessage({ type: 'flatten', dataUrl });
      } else {
        const flat = parsePsdFlattened(bytes.buffer as ArrayBuffer);
        const cv = (flat as { canvas?: OffscreenCanvas | null }).canvas;
        if (!cv) throw new Error(`${name}: 文件里既没有图层也没有合成图，无法导入`);
        const dataUrl = await canvasToDataUrl(cv);
        (flat as { canvas?: OffscreenCanvas | null }).canvas = undefined;
        cv.width = 0;
        self.postMessage({ type: 'flatten', dataUrl });
      }
      return;
    }

    // Anchor composite (what Photoshop shows on open)
    const anchor =
      ext === 'psb'
        ? parsePsb(bytes, (w: number, h: number) => new OffscreenCanvas(w, h) as never, { flattenOnly: true })
        : parsePsdFlattened(bytes.buffer as ArrayBuffer);
    const anchorCv = (anchor as { canvas?: OffscreenCanvas | null }).canvas;
    let anchorDataUrl: string | null = null;
    if (anchorCv) {
      anchorDataUrl = await canvasToDataUrl(anchorCv);
      (anchor as { canvas?: OffscreenCanvas | null }).canvas = undefined;
      anchorCv.width = 0;
    }

    // convertPsd — async with yields, but callbacks store placeholder strings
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

    // Batch-encode stored canvases to real PNG data URLs
    const encoded = new Map<string, string>();
    let done = 0;
    const total = canvasMap.size;
    for (const [key, cv] of canvasMap) {
      encoded.set(key, await canvasToDataUrl(cv));
      cv.width = 0;
      done++;
      if (done % 16 === 0 || done === total) {
        self.postMessage({ type: 'progress', done, total });
      }
    }

    for (const asset of layerAssets) {
      if (asset.dataUrl?.startsWith('__CANVAS__')) {
        asset.dataUrl = encoded.get(asset.dataUrl.slice('__CANVAS__'.length));
      }
      if (asset.maskDataUrl?.startsWith('__CANVAS__')) {
        asset.maskDataUrl = encoded.get(asset.maskDataUrl.slice('__CANVAS__'.length));
      }
    }

    self.postMessage({ type: 'done', anchorDataUrl, manifest, layerAssets, report });
  } catch (err) {
    self.postMessage({ type: 'error', message: (err as Error).message, stack: (err as Error).stack });
  }
};
