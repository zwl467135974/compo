import io

# document.ts: natural-space raster + doc→local mapping + natural export
p = 'editor/src/document.ts'
s = io.open(p, encoding='utf-8').read()

OLD = """  /** The layer's tile store, rasterized from its PNG on first paint. */
  getRaster(layerId: string): RasterStore | null {
    const layer = this.layers.find((l) => l.id === layerId);
    if (!layer || layer.kind !== 'image' || !layer.imageFile || !this.manifest) return null;
    let p = this.painted.get(layerId);
    if (p) return p.store;
    const bitmap = this.assets.get(layer.imageFile);
    const store = new RasterStore(this.manifest.canvas.width, this.manifest.canvas.height);
    if (bitmap) {
      const cv = document.createElement('canvas');
      cv.width = bitmap.width;
      cv.height = bitmap.height;
      const cx = cv.getContext('2d')!;
      cx.drawImage(bitmap as CanvasImageSource, 0, 0);
      store.loadFrom(cx.getImageData(0, 0, bitmap.width, bitmap.height).data, bitmap.width);
    }
    const canvas = document.createElement('canvas');
    canvas.width = this.manifest.canvas.width;
    canvas.height = this.manifest.canvas.height;
    // start from the full source pixels — tiles are overlaid as they change;
    // a blank canvas here would render unpainted regions transparent
    if (bitmap) canvas.getContext('2d')!.drawImage(bitmap as CanvasImageSource, 0, 0);
    this.painted.set(layerId, { store, strokeDisplay: null, canvas, dirtyTiles: new Set() });
    return store;
  }"""
NEW = """  /** The layer's tile store in LAYER-LOCAL space (the asset's natural size) —
   *  painted pixels live where the source pixels live; doc↔local mapping goes
   *  through the layer transform (see docToLocal / localToDoc). */
  getRaster(layerId: string): RasterStore | null {
    const layer = this.layers.find((l) => l.id === layerId);
    if (!layer || layer.kind !== 'image' || !layer.imageFile || !this.manifest) return null;
    let p = this.painted.get(layerId);
    if (p) return p.store;
    const bitmap = this.assets.get(layer.imageFile);
    const nw = bitmap?.width ?? layer.transform?.width ?? this.manifest.canvas.width;
    const nh = bitmap?.height ?? layer.transform?.height ?? this.manifest.canvas.height;
    const store = new RasterStore(nw, nh);
    const canvas = document.createElement('canvas');
    canvas.width = nw;
    canvas.height = nh;
    if (bitmap) {
      const cv = document.createElement('canvas');
      cv.width = nw;
      cv.height = nh;
      const cx = cv.getContext('2d')!;
      cx.drawImage(bitmap as CanvasImageSource, 0, 0);
      store.loadFrom(cx.getImageData(0, 0, nw, nh).data, nw);
      canvas.getContext('2d')!.drawImage(bitmap as CanvasImageSource, 0, 0);
    }
    this.painted.set(layerId, { store, strokeDisplay: null, canvas, dirtyTiles: new Set() });
    return store;
  }

  /** Doc point → layer-local px (translate + scale + flip; rotation ignored
   *  for paint targeting — PS paints in the layer's unrotated frame too). */
  docToLocal(layerId: string, x: number, y: number): { x: number; y: number; scale: number } | null {
    const layer = this.layers.find((l) => l.id === layerId);
    if (!layer || layer.kind !== 'image') return null;
    const p = this.painted.get(layerId);
    const asset = layer.imageFile ? this.assets.get(layer.imageFile) : undefined;
    const t = layer.transform;
    const nw = p?.store.width ?? asset?.width ?? t?.width ?? this.manifest?.canvas.width ?? 1;
    const nh = p?.store.height ?? asset?.height ?? t?.height ?? this.manifest?.canvas.height ?? 1;
    const tw = t?.width ?? nw;
    const th = t?.height ?? nh;
    const sx = tw / nw;
    const sy = th / nh;
    if (Math.abs(sx - sy) > 1e-6) return null; // anisotropic: not paint-targetable yet
    let lx = (x - (t?.x ?? 0)) / sx;
    let ly = (y - (t?.y ?? 0)) / sy;
    if (t?.flipX) lx = nw - lx;
    if (t?.flipY) ly = nh - ly;
    return { x: lx, y: ly, scale: sx };
  }"""
assert OLD in s
s = s.replace(OLD, NEW)

# exportPaintedPng: natural-size export
OLD2 = """  exportPaintedPng(layerId: string): string | null {
    const layer = this.layers.find((l) => l.id === layerId);
    if (!layer?.imageFile || !this.manifest) return null;
    const p = this.painted.get(layerId);
    if (!p) return null;
    const store = this.rasterOf(p);
    const buffer = new Uint8ClampedArray(this.manifest.canvas.width * this.manifest.canvas.height * 4);
    store.exportTo(buffer, this.manifest.canvas.width);
    const cv = document.createElement('canvas');
    cv.width = this.manifest.canvas.width;
    cv.height = this.manifest.canvas.height;
    cv.getContext('2d')!.putImageData(new ImageData(buffer, cv.width, cv.height), 0, 0);
    return cv.toDataURL('image/png');
  }"""
if OLD2 in s:
    NEW2 = """  exportPaintedPng(layerId: string): string | null {
    const layer = this.layers.find((l) => l.id === layerId);
    if (!layer?.imageFile) return null;
    const p = this.painted.get(layerId);
    if (!p) return null;
    const store = p.store;
    const buffer = new Uint8ClampedArray(store.width * store.height * 4);
    store.exportTo(buffer, store.width);
    const cv = document.createElement('canvas');
    cv.width = store.width;
    cv.height = store.height;
    cv.getContext('2d')!.putImageData(new ImageData(buffer, cv.width, cv.height), 0, 0);
    return cv.toDataURL('image/png');
  }"""
    s = s.replace(OLD2, NEW2)
io.open(p, 'w', encoding='utf-8', newline='\n').write(s)
print('document ok')
