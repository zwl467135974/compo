---
id: headless-painting
kind: capability
status: done
family: draw-type
tool: compo_apply
ui: the same strokes in the editor's brush; headless agents use the ops below
verify: `compo probe <dir> <points.json>` on the inked pixels
ps: Photoshop painting; the difference — the strokes are data (v13), the pixels are their deterministic rasterization.
---
# Headless painting (blank layers, v2 brush, alpha-safe grain)

## When to use it

An agent paints on a canvas without an editor: detail passes on rendered
frames, seams/rivets/wear on game assets, grain on a cut subject. The three
P0 moves, in order:

## Three steps

1. **A blank paint layer** — `addLayer` with no image source materializes a
   transparent raster itself; the caller touches no filesystem:

   ```json
   { "op": "addLayer", "layer": { "id": "detail", "kind": "image" } }
   ```

2. **A v2 brush stroke** — `strokePath` with a `brush` spec forwards to the
   native paint engine (stylus channels, flow, scattering, airbrush,
   symmetry, texture/dual tips). Points carry `pressure`; `record: true`
   mirrors the stroke into the layer's `strokes` (format v13):

   ```json
   { "op": "strokePath", "id": "detail", "record": true, "seed": 11,
     "brush": { "size": 6, "hardness": 0.8, "color": [30,34,44], "flow": 0.9, "pressure_size": true },
     "points": [{ "x": 30, "y": 60, "pressure": 1 }, { "x": 170, "y": 60, "pressure": 0.8 }] }
   ```

   Needs the native engine once: `cd engine-rs && cargo build --release`
   (or point `COMPO_NATIVE_ENGINE` at a compo-rs binary). Without it the
   error says exactly that.

   **Canvas grain** — the same op takes `grain` beside its `brush` (format 30
   for the record): a procedural pattern folded into the stroke, by each
   pixel's place in the layer. Only the ink is textured — the raster under it
   is untouched, the eraser removes by the same factor, and a mask stroke
   (`target: "mask"`) shows it as luma:

   ```json
   { "op": "strokePath", "id": "detail", "record": true, "seed": 11,
     "grain": { "style": "canvas", "size": 64, "seed": 3, "depth": 1 },
     "brush": { "size": 6, "hardness": 1, "color": [30,34,44] },
     "points": [{ "x": 30, "y": 60 }, { "x": 170, "y": 60 }] }
   ```

   `style` is `noise` (the default), `canvas`, `paper` or `dots`; `size` is
   the tile in px (default 128) and `depth` (0..1, required) how much of it
   the ink takes. `record: true` writes the grain on the layer's stroke
   record and takes the document to 30, so a replay paints it textured. The
   density tools (`strokePath { tool }`) have no canvas grain and refuse it.

3. **Alpha-safe grain** — `paintProcedural` defaults to
   `alpha: "preserve"`: procedural pixels land only inside the layer's
   existing silhouette. `"overwrite"` paints the whole rect (the pre-P0
   behavior).

## The transparent-subject recipe

Texture a non-rectangular subject in three lines:

```json
{ "op": "addLayer", "layer": { "id": "plate", "kind": "image" }, "imageSource": "plate.png" },
{ "op": "paintProcedural", "id": "plate", "kind": "grain", "seed": 4 },
{ "op": "setMaskSource", "id": "plate", "source": "plate" }
```

The explicit-mask alternative when you need the grain to follow a DIFFERENT
shape than the layer's own alpha: keep the default `alpha` (preserve), or
sample another layer's alpha with `setMaskSource source`.

## Traps

- `strokePath` v2 takes `target: "mask"` since format 28: the brush colour's
  luma lands on the mask (`erase: true` is black), the mask is created
  full-white when the layer has none, and the layer's pixels stay as they
  were. `record: true`, `setStrokes`, and `addStrokes` record and materialize
  mask records (`target: "mask"`) beside pixel records per target and bump the
  document to 28
- The v2 brush colour is straight RGBA — a 3-channel `[r,g,b]` is padded
  with alpha 1
- Rotated / anisotropic layers are not paint-targetable (the editor's rule)
