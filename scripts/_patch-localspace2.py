import io

# tools2d: map pointer into layer-local before stroking; brush size scaled
p = 'editor/src/tools2d.ts'
s = io.open(p, encoding='utf-8').read()

OLD = """      const stroke = new Stroke(
        store,
        { opacity: this.state.opacity, eraser: t === 'eraser', color, selection: selMask },
        { diameter: this.state.size, hardness: this.state.hardness },
      );
      this.stroke = { stroke, layerId, store, display: new Map() };
      this.strokeIsMask = isMask;
      this.applyStale(stroke.lineTo(p.x, p.y, e.pressure > 0 ? e.pressure : 1));
      return true;"""
NEW = """      // paint in LAYER-LOCAL space (see DocumentModel.docToLocal); masks stay
      // in document space (they stretch with the layer anyway)
      const local = isMask ? { x: p.x, y: p.y, scale: 1 } : this.doc.docToLocal(layerId, p.x, p.y);
      if (!local) return false;
      const selMask = null; // selection clipping happens in doc space — skipped for local strokes this pass
      const stroke = new Stroke(
        store,
        { opacity: this.state.opacity, eraser: t === 'eraser', color, selection: selMask },
        { diameter: Math.max(1, this.state.size / Math.max(local.scale, 1e-6)), hardness: this.state.hardness },
      );
      this.stroke = { stroke, layerId, store, display: new Map(), local: !isMask, scale: local.scale };
      this.strokeIsMask = isMask;
      this.applyStale(stroke.lineTo(local.x, local.y, e.pressure > 0 ? e.pressure : 1));
      return true;"""
assert OLD in s
s = s.replace(OLD, NEW)

# remove the now-duplicate earlier selMask/color block lines that computed selMask before
OLD_PRE = """      const selMask = this.selection.active ? this.selection.mask : null;
      // masks are grayscale: paint with the fg luma
      const [fr, fgc, fb] = this.state.fg;"""
NEW_PRE = """      // masks are grayscale: paint with the fg luma
      const [fr, fgc, fb] = this.state.fg;"""
assert OLD_PRE in s
s = s.replace(OLD_PRE, NEW_PRE)

# ActiveStroke: local flag
s = s.replace("""interface ActiveStroke {
  stroke: Stroke;
  layerId: string;
  store: RasterStore;
  display: Map<string, Uint8ClampedArray>;
}""",
"""interface ActiveStroke {
  stroke: Stroke;
  layerId: string;
  store: RasterStore;
  display: Map<string, Uint8ClampedArray>;
  /** true when coordinates are layer-local (needs mapping on move) */
  local: boolean;
  scale: number;
}""")

# pointerMove: map through the same transform
OLD_M = """    if (t === 'brush' || t === 'eraser') {
      if (this.stroke && e.buttons === 1) {
        // path smoothing: low-pass the pointer position (PS "smoothing")
        const k = this.state.smoothing;
        const lx = this.smoothX === null ? p.x : this.smoothX + (p.x - this.smoothX) * (1 - k);
        const ly = this.smoothY === null ? p.y : this.smoothY + (p.y - this.smoothY) * (1 - k);
        this.smoothX = lx;
        this.smoothY = ly;
        this.applyStale(this.stroke.stroke.lineTo(lx, ly, e.pressure > 0 ? e.pressure : 1));
      }
      return;
    }"""
NEW_M = """    if (t === 'brush' || t === 'eraser') {
      if (this.stroke && e.buttons === 1) {
        const k = this.state.smoothing;
        let lx = this.smoothX === null ? p.x : this.smoothX + (p.x - this.smoothX) * (1 - k);
        let ly = this.smoothY === null ? p.y : this.smoothY + (p.y - this.smoothY) * (1 - k);
        this.smoothX = lx;
        this.smoothY = ly;
        if (this.stroke.local) {
          const mapped = this.doc.docToLocal(this.stroke.layerId, lx, ly);
          if (!mapped) return;
          lx = mapped.x;
          ly = mapped.y;
        }
        this.applyStale(this.stroke.stroke.lineTo(lx, ly, e.pressure > 0 ? e.pressure : 1));
      }
      return;
    }"""
assert OLD_M in s
s = s.replace(OLD_M, NEW_M)
io.open(p, 'w', encoding='utf-8', newline='\n').write(s)
print('tools2d ok')
