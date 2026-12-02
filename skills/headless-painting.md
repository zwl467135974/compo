---
name: headless-painting
description: An agent paints on a canvas without an editor: detail passes on rendered frames, seams/rivets/wear on game assets, grain on a cut subject.
---

# Headless painting (blank layers, v2 brush, alpha-safe grain)

**Tool:** `compo_apply`
**UI:** the same strokes in the editor's brush; headless agents use the ops below
**Photoshop:** Photoshop painting; the difference — the strokes are data (v13), the pixels are their deterministic rasterization.

## When
An agent paints on a canvas without an editor: detail passes on rendered frames, seams/rivets/wear on game assets, grain on a cut subject. The three P0 moves, in order:

## Steps
1. **A blank paint layer** — `addLayer` with no image source materializes a transparent raster itself; the caller touches no filesystem: ```json { "op": "addLayer", "layer": { "id": "detail", "kind": "image" } } ```
2. **A v2 brush stroke** — `strokePath` with a `brush` spec forwards to the native paint engine (stylus channels, flow, scattering, airbrush, symmetry, texture/dual tips). Points carry `pressure`; `record: true` mirrors the stroke into the layer's `strokes` (format v13): ```json { "op": "strokePath", "id": "detail", "record": true, "seed": 11, "brush": { "size": 6, "hardness": 0.8, "color": [30,34,44], "flow": 0.9, "pressure_size": true }, "points": [{ "x": 30, "y": 60, "pressure": 1 }, { "x": 170, "y": 60, "pressure": 0.8 }] } ``` Needs the native engine once: `cd engine-rs && cargo build --release` (or point `COMPO_NATIVE_ENGINE` at a compo-rs binary). Without it the error says exactly that.
3. **Alpha-safe grain** — `paintProcedural` defaults to `alpha: "preserve"`: procedural pixels land only inside the layer's existing silhouette. `"overwrite"` paints the whole rect (the pre-P0 behavior).

## Traps
- `strokePath` v2 takes `target: "mask"` since format 28: the brush colour's luma lands on the mask (`erase: true` is black), the mask is created full-white when the layer has none, and the layer's pixels stay as they were. `record: true`, `setStrokes`, and `addStrokes` record and materialize mask records (`target: "mask"`) beside pixel records per target and bump the document to 28
- The v2 brush colour is straight RGBA — a 3-channel `[r,g,b]` is padded with alpha 1
- Rotated / anisotropic layers are not paint-targetable (the editor's rule)
