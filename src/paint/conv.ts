/**
 * Convolution-brush kernels over the shared tile store — blur / smudge /
 * forward-warp / dodge / burn / sponge. Extracted verbatim from the editor's
 * PixelEngine so the ops surface (`strokePath`) runs the EXACT interactive
 * math: one implementation, parity by construction. Dual-target (no DOM).
 *
 * The editor wraps this for live display + history; ops wraps it for
 * decode → stamp-walk → encode. `before` baselines and `touched` keys serve
 * the editor's undo capture.
 */
import { RasterStore, TILE, tileKey } from './tiles.js';

export type ConvKind = 'blur' | 'smudge' | 'warp' | 'dodge' | 'burn' | 'sponge';

/** Everything a convolution stamp needs; the editor's ActiveConvolution
 * structurally satisfies this (layerId rides along unused here). */
export interface ConvStroke {
  kind: ConvKind;
  radius: number;
  strength: number;
  spacing: number;
  last: { x: number; y: number } | null;
  selLocal: Uint8Array | null;
  before: Map<string, Uint8ClampedArray>;
  touched: Set<string>;
  /** smudge color buffer (w*h*4), set on first stamp */
  tip: Float32Array | null;
  tipW: number;
  tipH: number;
}

/** Direct (unmixed) write-back for warp stamps: falloff already lives in the
 * displacement. */
function writeDirect(store: RasterStore, st: ConvStroke, x0: number, y0: number, w: number, h: number, src: Float32Array): void {
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const tx = ((x0 + x) / TILE) | 0;
      const ty = ((y0 + y) / TILE) | 0;
      const key = tileKey(tx, ty);
      let tile = store.tiles.get(key);
      if (!tile) {
        tile = new Uint8ClampedArray(TILE * TILE * 4);
        store.tiles.set(key, tile);
      }
      if (!st.before.has(key)) st.before.set(key, tile.slice());
      const ti = (((y0 + y) % TILE) * TILE + ((x0 + x) % TILE)) * 4;
      tile[ti] = src[i];
      tile[ti + 1] = src[i + 1];
      tile[ti + 2] = src[i + 2];
      tile[ti + 3] = src[i + 3];
      st.touched.add(key);
    }
  }
}

/** Mixed write-back: radial falloff × strength × selection blends the
 * full-effect buffer over the captured original. */
function writeMixed(
  store: RasterStore,
  st: ConvStroke,
  x0: number, y0: number, w: number, h: number,
  src: Float32Array,
  orig: Float32Array,
  lx: number, ly: number, r: number,
): void {
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const dx = x0 + x + 0.5 - lx;
      const dy = y0 + y + 0.5 - ly;
      const d = Math.sqrt(dx * dx + dy * dy) / r;
      if (d >= 1) continue;
      const falloff = Math.pow(Math.cos(Math.min(1, d) * Math.PI / 2), 1.5);
      const sel = st.selLocal ? st.selLocal[(y0 + y) * store.width + (x0 + x)] / 255 : 1;
      const s = falloff * st.strength * sel;
      if (s <= 0) continue;
      const i = (y * w + x) * 4;
      const tx = (x0 + x) / TILE | 0;
      const ty = (y0 + y) / TILE | 0;
      const key = tileKey(tx, ty);
      let tile = store.tiles.get(key);
      if (!tile) {
        tile = new Uint8ClampedArray(TILE * TILE * 4);
        store.tiles.set(key, tile);
      }
      if (!st.before.has(key)) st.before.set(key, tile.slice());
      const ti = (((y0 + y) % TILE) * TILE + ((x0 + x) % TILE)) * 4;
      for (let ch = 0; ch < 4; ch++) {
        tile[ti + ch] = orig[i + ch] + (src[i + ch] - orig[i + ch]) * s;
      }
      st.touched.add(key);
    }
  }
}

/** One stamp of the convolution brush at layer-local (lx, ly). */
export function convStamp(store: RasterStore, st: ConvStroke, lx: number, ly: number): void {
  const r = Math.max(1, st.radius);
  const x0 = Math.max(0, Math.floor(lx - r));
  const y0 = Math.max(0, Math.floor(ly - r));
  const x1 = Math.min(store.width, Math.ceil(lx + r));
  const y1 = Math.min(store.height, Math.ceil(ly + r));
  if (x1 <= x0 || y1 <= y0) { st.last = { x: lx, y: ly }; return; }
  const w = x1 - x0;
  const h = y1 - y0;

  // read the tip region
  const buf = new Float32Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const tile = store.tiles.get(tileKey((x0 + x) / TILE | 0, (y0 + y) / TILE | 0));
      const i = (y * w + x) * 4;
      if (!tile) continue;
      const ti = (((y0 + y) % TILE) * TILE + ((x0 + x) % TILE)) * 4;
      buf[i] = tile[ti]; buf[i + 1] = tile[ti + 1]; buf[i + 2] = tile[ti + 2]; buf[i + 3] = tile[ti + 3];
    }
  }

  if (st.kind === 'warp') {
    // forward warp (PS 液化/向前变形): pixels inside the brush move along
    // the drag delta, weighted by the radial falloff. Backward-mapped with
    // bilinear sampling so the result has no holes.
    const dx = lx - (st.last ? st.last.x : lx);
    const dy = ly - (st.last ? st.last.y : ly);
    if (st.last && (Math.abs(dx) > 1e-3 || Math.abs(dy) > 1e-3)) {
      const m = Math.ceil(Math.hypot(dx, dy)) + 1;
      const mx0 = Math.max(0, Math.floor(lx - r - m));
      const my0 = Math.max(0, Math.floor(ly - r - m));
      const mx1 = Math.min(store.width, Math.ceil(lx + r + m));
      const my1 = Math.min(store.height, Math.ceil(ly + r + m));
      const mw = mx1 - mx0;
      const mh = my1 - my0;
      if (mw > 0 && mh > 0) {
        const mbuf = new Float32Array(mw * mh * 4);
        for (let y = 0; y < mh; y++) {
          for (let x = 0; x < mw; x++) {
            const tile = store.tiles.get(tileKey(((mx0 + x) / TILE) | 0, ((my0 + y) / TILE) | 0));
            const i = (y * mw + x) * 4;
            if (!tile) continue;
            const ti = (((my0 + y) % TILE) * TILE + ((mx0 + x) % TILE)) * 4;
            mbuf[i] = tile[ti]; mbuf[i + 1] = tile[ti + 1]; mbuf[i + 2] = tile[ti + 2]; mbuf[i + 3] = tile[ti + 3];
          }
        }
        const out = mbuf.slice();
        const sample = (px: number, py: number, i: number): void => {
          const cx = Math.min(mw - 1, Math.max(0, px - mx0));
          const cy = Math.min(mh - 1, Math.max(0, py - my0));
          const x0i = Math.floor(cx);
          const y0i = Math.floor(cy);
          const x1i = Math.min(mw - 1, x0i + 1);
          const y1i = Math.min(mh - 1, y0i + 1);
          const fx = cx - x0i;
          const fy = cy - y0i;
          for (let ch = 0; ch < 4; ch++) {
            const a00 = mbuf[(y0i * mw + x0i) * 4 + ch];
            const a10 = mbuf[(y0i * mw + x1i) * 4 + ch];
            const a01 = mbuf[(y1i * mw + x0i) * 4 + ch];
            const a11 = mbuf[(y1i * mw + x1i) * 4 + ch];
            out[i + ch] = (a00 * (1 - fx) + a10 * fx) * (1 - fy) + (a01 * (1 - fx) + a11 * fx) * fy;
          }
        };
        for (let y = Math.max(0, Math.ceil(ly - r)); y < Math.min(store.height, Math.ceil(ly + r)); y++) {
          for (let x = Math.max(0, Math.ceil(lx - r)); x < Math.min(store.width, Math.ceil(lx + r)); x++) {
            const fx = x + 0.5 - lx;
            const fy = y + 0.5 - ly;
            const dist = Math.hypot(fx, fy);
            if (dist >= r) continue;
            const falloff = Math.pow(Math.cos((dist / r) * (Math.PI / 2)), 1.5) * st.strength;
            const sel = st.selLocal ? st.selLocal[y * store.width + x] / 255 : 1;
            if (sel <= 0) continue;
            // out is laid out as the (mw×mh) region, not the store grid
            const i = ((y - my0) * mw + (x - mx0)) * 4;
            sample(x + 0.5 - dx * falloff * sel, y + 0.5 - dy * falloff * sel, i);
          }
        }
        writeDirect(store, st, mx0, my0, mw, mh, out);
      }
    }
    st.last = { x: lx, y: ly };
    return;
  }

  if (st.kind === 'blur') {
    // 3 passes of separable box blur ≈ gaussian (same trick as adjustments)
    const radius = Math.max(1, Math.round(r * 0.35));
    let src = buf.slice();
    const tmp = new Float32Array(w * h * 4);
    for (let pass = 0; pass < 3; pass++) {
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          let a0 = 0, a1 = 0, a2 = 0, a3 = 0, n = 0;
          for (let k = -radius; k <= radius; k++) {
            const sx = Math.min(w - 1, Math.max(0, x + k));
            const i = (y * w + sx) * 4;
            a0 += src[i]; a1 += src[i + 1]; a2 += src[i + 2]; a3 += src[i + 3]; n++;
          }
          const i = (y * w + x) * 4;
          tmp[i] = a0 / n; tmp[i + 1] = a1 / n; tmp[i + 2] = a2 / n; tmp[i + 3] = a3 / n;
        }
      }
      for (let x = 0; x < w; x++) {
        for (let y = 0; y < h; y++) {
          let a0 = 0, a1 = 0, a2 = 0, a3 = 0, n = 0;
          for (let k = -radius; k <= radius; k++) {
            const sy = Math.min(h - 1, Math.max(0, y + k));
            const i = (sy * w + x) * 4;
            a0 += tmp[i]; a1 += tmp[i + 1]; a2 += tmp[i + 2]; a3 += tmp[i + 3]; n++;
          }
          const i = (y * w + x) * 4;
          src[i] = a0 / n; src[i + 1] = a1 / n; src[i + 2] = a2 / n; src[i + 3] = a3 / n;
        }
      }
    }
    // write back: radial falloff × strength × selection
    writeMixed(store, st, x0, y0, w, h, src, buf, lx, ly, r);
  } else if (st.kind === 'dodge' || st.kind === 'burn' || st.kind === 'sponge') {
    // PS tone tools: each pixel maps to its FULL-effect target — dodge =
    // gamma 1/1.6 (lighten), burn = gamma 1.6 (darken), sponge = saturation
    // ×2 — and writeMixed blends toward it by falloff×strength
    const out = buf.slice();
    for (let i = 0; i < out.length; i += 4) {
      const luma = 0.299 * out[i] + 0.587 * out[i + 1] + 0.114 * out[i + 2];
      for (let ch = 0; ch < 3; ch++) {
        const v = out[i + ch];
        if (st.kind === 'dodge') out[i + ch] = 255 * Math.pow(v / 255, 1 / 1.6);
        else if (st.kind === 'burn') out[i + ch] = 255 * Math.pow(v / 255, 1.6);
        else out[i + ch] = luma + (v - luma) * 2;
      }
    }
    writeMixed(store, st, x0, y0, w, h, out, buf, lx, ly, r);
  } else {
    // smudge: the tip buffer DRAGS colors — deposit first (blend the
    // carried colors over the fresh sample), then pick the written mix back
    // up as the new tip. Converging the tip toward the sample before
    // writing would just rewrite the current pixels (a no-op).
    if (!st.tip || st.tipW !== w || st.tipH !== h) {
      st.tip = buf.slice();
      st.tipW = w;
      st.tipH = h;
    }
    const tip = st.tip;
    const mix = Math.min(1, st.strength * 0.85);
    for (let i = 0; i < buf.length; i += 4) {
      const ta = tip[i + 3] / 255; // transparent tip carries no color
      for (let ch = 0; ch < 3; ch++) {
        tip[i + ch] = buf[i + ch] + (tip[i + ch] - buf[i + ch]) * mix * ta;
      }
      tip[i + 3] = buf[i + 3] + (tip[i + 3] - buf[i + 3]) * mix;
    }
    writeMixed(store, st, x0, y0, w, h, tip, buf, lx, ly, r);
  }
  st.last = { x: lx, y: ly };
}
