/**
 * PSD smart-object warp — reads the placed-layer descriptor's warp block
 * (SoLd data: 'soLD' + u32 version + VersionedDescriptor 16) and bakes the
 * custom-envelope mesh warp into the layer's pixels. The mesh = a 4×4
 * control grid in DOC px carried as two UnFl[#Pxl] n=16 planes (Hrzn =
 * x coords, Vrtc = y coords, row-major); the surface is the standard Coons
 * patch over the four boundary cubic Beziers (each edge row/col = its 4
 * grid points as a cubic Bezier: endpoints + 2 controls). Bake = inverse
 * mapping per destination pixel through a 32×32 subdivided patch grid with
 * per-cell inverse bilinear. Dual-target: mirrored formula-for-formula in
 * engine-rs/src/psd/warp.rs.
 */

export interface WarpMesh {
  /** the warpStyle enum value ('warpCustom' for the mesh) */
  style: string;
  /** the warp's classFloatRect bounds (doc px) */
  bounds: { top: number; left: number; bottom: number; right: number };
  /** 16 x coords, row-major (4 rows × 4 cols), doc px */
  hrzn: number[];
  /** 16 y coords, row-major, doc px */
  vrtc: number[];
}

class Rd {
  view: DataView;
  off: number;
  constructor(public b: Uint8Array, at: number) {
    this.view = new DataView(b.buffer, b.byteOffset, b.byteLength);
    this.off = at;
  }
  u8(): number { return this.view.getUint8(this.off++); }
  u16(): number { const v = this.view.getUint16(this.off, false); this.off += 2; return v; }
  u32(): number { const v = this.view.getUint32(this.off, false); this.off += 4; return v; }
  i32(): number { const v = this.view.getInt32(this.off, false); this.off += 4; return v; }
  f64(): number { const v = this.view.getFloat64(this.off, false); this.off += 8; return v; }
  ascii(n: number): string { let s = ''; for (let i = 0; i < n; i++) s += String.fromCharCode(this.u8()); return s; }
  unicode(): string {
    const n = this.u32();
    let s = '';
    for (let i = 0; i < n; i++) { const u = this.u16(); if (u) s += String.fromCharCode(u); }
    return s;
  }
  id(): string {
    const l = this.u32();
    if (l === 0) return this.ascii(4);
    const s = String.fromCharCode(...this.b.subarray(this.off, Math.min(this.off + l, this.b.length)));
    this.off += l;
    return s;
  }
}

/** Parses the mesh out of SoLd data; null when the block carries no custom
 *  envelope (no warp Objc, a non-custom style, or a walk that runs off the
 *  rails — loudly null, never partial). */
export function parseWarpMesh(sold: Uint8Array): WarpMesh | null {
  try {
    const r = new Rd(sold, 0);
    if (r.ascii(4) !== 'soLD') return null;
    r.u32(); // SoLd's own version (4)
    if (r.u32() !== 16) return null; // the descriptor version (16)
    let style = '';
    let bounds: WarpMesh['bounds'] | null = null;
    let hrzn: number[] | null = null;
    let vrtc: number[] | null = null;
    const walkDesc = (depth: number, inBounds: boolean): void => {
      if (depth > 8) return;
      r.unicode();
      r.id();
      const items = r.u32();
      for (let i = 0; i < items; i++) {
        const key = r.id();
        const ty = r.ascii(4);
        if (ty === 'Objc' || ty === 'GlbC') {
          const sub = key === 'bounds';
          if (sub) bounds = { top: 0, left: 0, bottom: 0, right: 0 };
          walkDesc(depth + 1, sub);
          continue;
        }
        if (ty === 'doub') {
          const v = r.f64();
          if (inBounds && bounds) {
            // the classFloatRect keys are 4-char codes: 'Top ', 'Left', 'Btom', 'Rght'
            if (key === 'Top ' || key === 'Top') bounds.top = v;
            else if (key === 'Left') bounds.left = v;
            else if (key === 'Btom' || key === 'Bottom') bounds.bottom = v;
            else if (key === 'Rght' || key === 'Right') bounds.right = v;
          }
          continue;
        }
        if (ty === 'long') { r.i32(); continue; }
        if (ty === 'bool') { r.u8(); continue; }
        if (ty === 'TEXT') { r.unicode(); continue; }
        if (ty === 'enum') {
          const _t = r.id();
          const v = r.id();
          if (key === 'warpStyle') style = v;
          void _t;
          continue;
        }
        if (ty === 'ObAr') {
          r.u32(); // prefix (16)
          r.unicode();
          r.id();
          const items2 = r.u32();
          for (let k = 0; k < items2; k++) {
            const key2 = r.id();
            const ty2 = r.ascii(4);
            if (ty2 !== 'UnFl') return; // unknown inside the envelope — abort
            const unit = r.ascii(4);
            void unit;
            const c = r.u32();
            const vs: number[] = [];
            for (let q = 0; q < c; q++) vs.push(r.f64());
            if (key2 === 'meshPoints' && c >= 16) {
              // interleaved x,y pairs — take the first 16 pairs
              hrzn = vs.filter((_, idx) => idx % 2 === 0);
              vrtc = vs.filter((_, idx) => idx % 2 === 1);
            } else if (key2 === 'Hrzn' && c >= 16) hrzn = vs.slice();
            else if (key2 === 'Vrtc' && c >= 16) vrtc = vs.slice();
          }
          continue;
        }
        if (ty === 'VlLs' || ty === 'list') {
          const c = r.u32();
          for (let k = 0; k < c; k++) {
            const t2 = r.ascii(4);
            if (t2 === 'doub') { r.f64(); continue; }
            if (t2 === 'Objc' || t2 === 'GlbC') { walkDesc(depth + 1, false); continue; }
            if (t2 === 'TEXT') { r.unicode(); continue; }
            if (t2 === 'long') { r.i32(); continue; }
            if (t2 === 'bool') { r.u8(); continue; }
            return; // unknown list item — abort
          }
          continue;
        }
        if (ty === 'tdta' || ty === 'alis' || ty === 'Pth ') { const bl = r.u32(); r.off += bl; continue; }
        if (ty === 'Clss') { r.unicode(); r.id(); continue; }
        return; // unknown type — abort loudly null
      }
    };
    walkDesc(0, false);
    const H = hrzn as number[] | null;
    const V = vrtc as number[] | null;
    if (!style || !H || !V || H.length !== 16 || V.length !== 16) return null;
    if (!bounds) {
      bounds = { top: Math.min(...V), left: Math.min(...H), bottom: Math.max(...V), right: Math.max(...H) };
    }
    return { style, bounds, hrzn: H, vrtc: V };
  } catch {
    return null;
  }
}

// ---- the bake ---------------------------------------------------------------

/** The cubic Bezier basis (the tensor-product control-net model: all 16
 *  grid points are Bezier controls; only the 4 corners lie on the surface). */
function bez(p0: number, p1: number, p2: number, p3: number, t: number): number {
  const mt = 1 - t;
  const a = mt * mt * mt, b = 3 * mt * mt * t, c = 3 * mt * t * t, d = t * t * t;
  return a * p0 + b * p1 + c * p2 + d * p3;
}

/** The Coons-patch surface at (u,v): the four boundary cubic Beziers. */
function surface(mesh: WarpMesh, u: number, v: number): [number, number] {
  const { hrzn: H, vrtc: V } = mesh;
  // rows of the grid: point (r,c) = (H[r*4+c], V[r*4+c])
  // the tensor-product bicubic Bezier: X(u,v) = Su(u)^T · P · Sv(v)
  const Bu0 = (1 - u) * (1 - u) * (1 - u), Bu1 = 3 * (1 - u) * (1 - u) * u, Bu2 = 3 * (1 - u) * u * u, Bu3 = u * u * u;
  const Bv0 = (1 - v) * (1 - v) * (1 - v), Bv1 = 3 * (1 - v) * (1 - v) * v, Bv2 = 3 * (1 - v) * v * v, Bv3 = v * v * v;
  const Bu = [Bu0, Bu1, Bu2, Bu3];
  const Bv = [Bv0, Bv1, Bv2, Bv3];
  let x = 0, y = 0;
  for (let i = 0; i < 4; i++) {
    for (let j = 0; j < 4; j++) {
      const wgt = Bu[i] * Bv[j];
      // PS stores the mesh COLUMN-major: Hrzn[c*4+r] is the x of point
      // (r=i, c=j) — verified against the instrument's own composite
      x += wgt * H[j * 4 + i];
      y += wgt * V[j * 4 + i];
    }
  }
  return [x, y];
}

/** Bakes the custom-envelope warp: samples the layer's straight RGBA
 *  (w×h) through the inverse of the mesh surface into the mesh's DOC-px
 *  bbox. Returns the bbox-sized RGBA (transparent where the surface
 *  doesn't cover) plus the bbox rect. */
export function bakeWarpMesh(
  rgba: Uint8ClampedArray, w: number, h: number, mesh: WarpMesh,
): { rgba: Uint8ClampedArray; width: number; height: number; left: number; top: number } {
  const xs = mesh.hrzn, ys = mesh.vrtc;
  const left = Math.max(0, Math.floor(Math.min(...xs)));
  const top = Math.max(0, Math.floor(Math.min(...ys)));
  const right = Math.min(Math.ceil(Math.max(...xs)), w + mesh.bounds.right - 0);
  const bottom = Math.min(Math.ceil(Math.max(...ys)), h + mesh.bounds.bottom - 0);
  const bw = Math.max(1, Math.ceil(Math.max(...xs)) - left);
  const bh = Math.max(1, Math.ceil(Math.max(...ys)) - top);
  void right; void bottom;
  const out = new Uint8ClampedArray(bw * bh * 4);
  // forward surface on a 33×33 grid, then per-cell 2-triangle affine
  // texture mapping (the classic warp render: no holes, no seams, and the
  // inverse is exact per triangle)
  const GN = 32;
  const gx = new Float64Array((GN + 1) * (GN + 1));
  const gy = new Float64Array((GN + 1) * (GN + 1));
  for (let j = 0; j <= GN; j++) {
    for (let i = 0; i <= GN; i++) {
      const [x, y] = surface(mesh, i / GN, j / GN);
      gx[j * (GN + 1) + i] = x;
      gy[j * (GN + 1) + i] = y;
    }
  }
  const minx = Math.min(...gx), maxx = Math.max(...gx);
  const miny = Math.min(...gy), maxy = Math.max(...gy);
  const bl = Math.max(0, Math.floor(minx) - left);
  const bt = Math.max(0, Math.floor(miny) - top);
  const put = (x: number, y: number, u: number, v: number): void => {
    const sxp = Math.min(w - 1, Math.max(0, u * (w - 1)));
    const syp = Math.min(h - 1, Math.max(0, v * (h - 1)));
    const x0 = Math.floor(sxp), y0 = Math.floor(syp);
    const x1 = Math.min(w - 1, x0 + 1), y1 = Math.min(h - 1, y0 + 1);
    const fx = sxp - x0, fy = syp - y0;
    const di = (y * bw + x) * 4;
    for (let c = 0; c < 4; c++) {
      const s00 = rgba[(y0 * w + x0) * 4 + c], s10 = rgba[(y0 * w + x1) * 4 + c];
      const s01 = rgba[(y1 * w + x0) * 4 + c], s11 = rgba[(y1 * w + x1) * 4 + c];
      out[di + c] = (s00 * (1 - fx) * (1 - fy) + s10 * fx * (1 - fy) + s01 * (1 - fx) * fy + s11 * fx * fy) as number;
    }
  };
  for (let j = 0; j < GN; j++) {
    for (let i = 0; i < GN; i++) {
      const u0 = i / GN, v0 = j / GN, u1 = (i + 1) / GN, v1 = (j + 1) / GN;
      const x00 = gx[j * (GN + 1) + i], y00 = gy[j * (GN + 1) + i];
      const x10 = gx[j * (GN + 1) + i + 1], y10 = gy[j * (GN + 1) + i + 1];
      const x01 = gx[(j + 1) * (GN + 1) + i], y01 = gy[(j + 1) * (GN + 1) + i];
      const x11 = gx[(j + 1) * (GN + 1) + i + 1], y11 = gy[(j + 1) * (GN + 1) + i + 1];
      // the cell's bbox in bake-local px
      const bx0 = Math.max(bl, Math.floor(Math.min(x00, x10, x01, x11) - left));
      const bx1 = Math.min(bw, Math.ceil(Math.max(x00, x10, x01, x11) - left));
      const by0 = Math.max(bt, Math.floor(Math.min(y00, y10, y01, y11) - top));
      const by1 = Math.min(bh, Math.ceil(Math.max(y00, y10, y01, y11) - top));
      if (bx1 <= bx0 || by1 <= by0) continue;
      // two triangles: (00,10,11) and (00,11,01) — standard affine-inverse
      // rasterization (barycentric solve per pixel)
      for (const tri of [
        { ax: x00, ay: y00, bx: x10, by: y10, cx: x11, cy: y11, ua: u0, va: v0, ub: u1, vb: v0, uc: u1, vc: v1 },
        { ax: x00, ay: y00, bx: x11, by: y11, cx: x01, cy: y01, ua: u0, va: v0, ub: u1, vb: v1, uc: u0, vc: v1 },
      ]) {
        const { ax, ay, bx, by, cx, cy } = tri;
        const den = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy);
        if (Math.abs(den) < 1e-12) continue;
        const bx0 = Math.max(bl, Math.floor(Math.min(ax, bx, cx) - left));
        const bx1 = Math.min(bw, Math.ceil(Math.max(ax, bx, cx) - left));
        const by0 = Math.max(bt, Math.floor(Math.min(ay, by, cy) - top));
        const by1 = Math.min(bh, Math.ceil(Math.max(ay, by, cy) - top));
        for (let y = by0; y < by1; y++) {
          for (let x = bx0; x < bx1; x++) {
            const px = x + left + 0.5;
            const py = y + top + 0.5;
            const a = ((by - cy) * (px - cx) + (cx - bx) * (py - cy)) / den;
            const b = ((cy - ay) * (px - cx) + (ax - cx) * (py - cy)) / den;
            const c = 1 - a - b;
            if (a < -1e-6 || b < -1e-6 || c < -1e-6) continue;
            const uu = a * tri.ua + b * tri.ub + c * tri.uc;
            const vv = a * tri.va + b * tri.vb + c * tri.vc;
            if (uu < 0 || uu > 1 || vv < 0 || vv > 1) continue;
            put(x, y, uu, vv);
          }
        }
      }
    }
  }

  return { rgba: out, width: bw, height: bh, left, top };
}
